import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as statuses from '../src/records/status.js';

import { pool } from '../src/db.js';
import { ingestBotMessage } from '../src/channels/inbound.js';
import { getDistribution, saveDistribution, type DistributionSetting } from '../src/helpdesk/settings.js';
import { takeTicket } from '../src/helpdesk/queue.js';
import { recordVisibleTo, setStatus } from '../src/records.js';
import { slaTick } from '../src/worker.js';
import { mergeRecords } from '../src/records-merge.js';

/**
 * Очередь обращений на живой базе (решение владельца 12.10.2026): обращение
 * рождается без исполнителя, линия узнаёт о нём, первый нажавший «Взять в
 * работу» — исполнитель; автораспределение отдаёт обращение самому свободному.
 *
 * Настройка распределения — на весь аккаунт, поэтому все проверки, которые от
 * неё зависят, живут в этом файле и идут по порядку.
 */
const SLOW = { timeout: 60000 };
const ACC = 1;
const RUN = Date.now();
const MARK = `it-queue-${RUN}`;

/** boss — администратор: ему эскалация, когда обращение так никто и не взял. */
const users: Record<'a' | 'b' | 'c' | 'd' | 'e' | 'boss', number> = { a: 0, b: 0, c: 0, d: 0, e: 0, boss: 0 };
const bots = { line: 0, team: 0, auto: 0 };
/** Команда бота — её передаёт вебхук (webhook.ts), здесь так же. */
const botTeam = new Map<number, number | null>();
let teamId = 0;
let savedSetting: DistributionSetting;
let event = 0;

async function makeUser(key: keyof typeof users): Promise<void> {
  users[key] = Number((await pool.query<{ id: number }>(
    `INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash)
     VALUES ($1, $2, $3, 'Оператор', $4, 'staff', 'active', 'x') RETURNING id`,
    [ACC, `${MARK}-${key}`, `Оператор-${key.toUpperCase()}`, key === 'boss' ? 'admin' : 'member']
  )).rows[0]!.id);
}

async function makeBot(title: string, operators: number[], team: number | null): Promise<number> {
  const id = await insertBot(title, operators, team);
  botTeam.set(id, team);
  return id;
}

async function insertBot(title: string, operators: number[], team: number | null): Promise<number> {
  return Number((await pool.query<{ id: number }>(
    `INSERT INTO channel_bots (account_id, channel, external_id, title, token_enc, assignee_ids, team_id, connected_at)
     VALUES ($1, 'telegram', $2, $3, 'enc:v1:test', $4::bigint[], $5, now()) RETURNING id`,
    [ACC, `${MARK}-${title}`, `${MARK} ${title}`, operators, team]
  )).rows[0]!.id);
}

/** Сообщение клиента в бота — тот же путь, что у вебхука. */
async function write(botId: number, sender: string, text: string): Promise<number> {
  event += 1;
  const result = await ingestBotMessage({
    channel: 'telegram', externalId: sender, from: { name: `Клиент ${sender}` }, text,
    bot: { id: botId, eventKey: `${MARK}-${event}`, senderId: sender, teamId: botTeam.get(botId) ?? null },
  });
  if (!result) throw new Error('сообщение не принято');
  return result.recordId;
}

async function notes(recordId: number, type?: string): Promise<{ user_id: number; type: string; text: string; read_at: Date | null }[]> {
  return (await pool.query(
    `SELECT user_id, type, text, read_at FROM notifications WHERE record_id = $1 AND ($2::text IS NULL OR type = $2)
      ORDER BY id`, [recordId, type ?? null]
  )).rows.map((r) => ({ ...r, user_id: Number(r.user_id) }));
}

async function assignees(recordId: number): Promise<number[]> {
  return (await pool.query(`SELECT user_id FROM record_assignees WHERE record_id = $1 AND role = 'assignee' ORDER BY user_id`,
    [recordId])).rows.map((r) => Number(r.user_id));
}

async function statusKey(recordId: number): Promise<string> {
  return (await pool.query(`SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1`,
    [recordId])).rows[0]?.key;
}

beforeAll(async () => {
  savedSetting = await getDistribution(pool, ACC);
  await saveDistribution(ACC, 'queue', 0);
  for (const key of Object.keys(users) as (keyof typeof users)[]) await makeUser(key);
  teamId = Number((await pool.query<{ id: number }>(
    `INSERT INTO teams (account_id, name) VALUES ($1, $2) RETURNING id`, [ACC, MARK]
  )).rows[0]!.id);
  await pool.query('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [teamId, users.c]);
  bots.line = await makeBot('line', [users.a, users.b], null);
  bots.team = await makeBot('team', [], teamId);
  bots.auto = await makeBot('auto', [users.d, users.e], null);
}, 60000);

afterAll(async () => {
  await saveDistribution(ACC, savedSetting.mode, 0);
  const ids = Object.values(bots).map(String);
  const contacts = (await pool.query(
    `SELECT DISTINCT contact_id AS id FROM records WHERE data->>'botId' = ANY($1::text[])`, [ids]
  )).rows.map((r) => r.id);
  await pool.query(`DELETE FROM records WHERE data->>'botId' = ANY($1::text[])`, [ids]);
  if (contacts.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [contacts]);
  await pool.query('DELETE FROM channel_bots WHERE id = ANY($1::bigint[])', [Object.values(bots)]);
  await pool.query('DELETE FROM notifications WHERE user_id = ANY($1::bigint[])', [Object.values(users)]);
  // Смены статуса от имени тестовых операторов остались в журнале событий.
  await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [Object.values(users)]);
  await pool.query('DELETE FROM team_members WHERE team_id = $1', [teamId]);
  await pool.query('DELETE FROM teams WHERE id = $1', [teamId]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [Object.values(users)]);
}, 60000);

describe('Очередь обращений (живая база)', () => {
  it('новое обращение — в очереди: исполнителя нет, срок SLA стоит, «Новое обращение» у всех операторов линии', SLOW, async () => {
    const id = await write(bots.line, `${RUN}1`, 'Не печатает касса');

    expect(await assignees(id)).toEqual([]);
    const rec = (await pool.query('SELECT sla_deadline_at FROM records WHERE id = $1', [id])).rows[0];
    expect(rec.sla_deadline_at).not.toBeNull();
    const fresh = await notes(id, 'ticket_new');
    expect(fresh.map((n) => n.user_id).sort()).toEqual([users.a, users.b].sort());
    expect(fresh[0]?.text).toContain(`Новое обращение №${id}`);
    const created = await pool.query(
      `SELECT 1 FROM domain_events WHERE aggregate_id = $1 AND type = 'record.created'`, [id]);
    expect(created.rowCount).toBe(1);
  });

  it('оператор бота вне команды обращения видит его и может взять — он участник', SLOW, async () => {
    const id = await write(bots.line, `${RUN}11`, 'Видно ли мне?');
    expect(await recordVisibleTo(id, { userId: users.a, role: 'member', isStaff: true })).toBe(true);
    const roles = (await pool.query(
      `SELECT user_id, role FROM record_assignees WHERE record_id = $1 ORDER BY user_id`, [id])).rows;
    expect(roles.map((r) => [Number(r.user_id), r.role])).toEqual([[users.a, 'participant'], [users.b, 'participant']]);
    expect(await assignees(id)).toEqual([]);
  });

  it('у бота без своих операторов линия — его команда', SLOW, async () => {
    const id = await write(bots.team, `${RUN}2`, 'Вопрос по договору');
    expect((await notes(id, 'ticket_new')).map((n) => n.user_id)).toEqual([users.c]);
    // Команда видит обращение и так: вся команда в «Участниках» — шум (жучок №131).
    const roles = (await pool.query(`SELECT user_id FROM record_assignees WHERE record_id = $1`, [id])).rows;
    expect(roles).toEqual([]);
    expect(await recordVisibleTo(id, { userId: users.c, role: 'member', isStaff: true })).toBe(true);
  });

  it('клиент пишет ещё — пока «Новое обращение» не прочитано, второго уведомления нет', SLOW, async () => {
    const sender = `${RUN}3`;
    const id = await write(bots.line, sender, 'Первое');
    await write(bots.line, sender, 'Второе');
    expect(await notes(id, 'client_message')).toEqual([]);

    await pool.query('UPDATE notifications SET read_at = now() WHERE record_id = $1 AND user_id = $2', [id, users.a]);
    expect(await write(bots.line, sender, 'Третье, длинное '.repeat(20))).toBe(id);
    const replies = await notes(id, 'client_message');
    expect(replies.map((n) => n.user_id)).toEqual([users.a]);
    expect(replies[0]?.text).toMatch(/^Клиент написал в обращение №\d+: «Третье, длинное/);
    expect(replies[0]!.text.length).toBeLessThan(200);
  });

  it('«Взять в работу»: исполнитель, «В работе», время реакции в истории, у линии гаснет «Новое обращение»', SLOW, async () => {
    const id = await write(bots.line, `${RUN}4`, 'Нужна помощь');
    const taken = await takeTicket(id, { userId: users.a, role: 'member' });

    expect(taken).toMatchObject({ recordId: id, takenBy: users.a, alreadyTaken: false, statusKey: 'in_progress', statusWarning: null });
    expect(taken.reactionSeconds).toBeGreaterThanOrEqual(0);
    expect(await assignees(id)).toEqual([users.a]);
    expect(await statusKey(id)).toBe('in_progress');
    const rec = (await pool.query('SELECT taken_by, taken_at FROM records WHERE id = $1', [id])).rows[0];
    expect(Number(rec.taken_by)).toBe(users.a);
    const history = (await pool.query(
      `SELECT text FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'taken'`, [id])).rows;
    expect(history).toEqual([{ text: expect.stringMatching(/^взято в работу (менее чем )?через /) }]);
    expect((await notes(id, 'ticket_new')).every((n) => n.read_at != null)).toBe(true);

    await expect(takeTicket(id, { userId: users.b, role: 'member' }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('Оператор-A') });
    await expect(takeTicket(id, { userId: users.a, role: 'member' })).resolves.toMatchObject({ alreadyTaken: true });
  });

  it('запрет перехода сохраняет исполнителя, показывает текущий статус и не дублирует взятие', SLOW, async () => {
    const id = await write(bots.line, `${RUN}58`, 'Требуется пояснение');
    const transition = vi.spyOn(statuses, 'setStatusInTransaction').mockRejectedValue(new Error('Требуется комментарий'));
    try {
      const actor = { userId: users.a, role: 'member' as const };
      const first = await takeTicket(id, actor);
      expect(first).toMatchObject({ statusKey: 'new', statusWarning: expect.stringContaining('Перевести обращение') });
      expect(await assignees(id)).toEqual([users.a]);
      expect(await takeTicket(id, actor)).toMatchObject({ alreadyTaken: true, reactionSeconds: null, takenAt: first.takenAt });
      expect((await pool.query(
        `SELECT id FROM record_actions WHERE record_id=$1 AND payload->>'kind'='taken'`, [id])).rows).toHaveLength(1);
    } finally {
      transition.mockRestore();
    }
  });

  it('обращение из Planfix: взять можно, но время реакции не пишется (аудит 16.10.2026 — 867 дней)', SLOW, async () => {
    const id = await write(bots.line, `${RUN}12`, 'Старое обращение');
    await pool.query(
      `UPDATE records SET created_at = now() - interval '867 days', data = data || '{"_planfixId": 56947}'::jsonb WHERE id = $1`,
      [id]);
    const taken = await takeTicket(id, { userId: users.a, role: 'member' });

    expect(taken).toMatchObject({ reactionSeconds: null, alreadyTaken: false });
    expect(await assignees(id)).toEqual([users.a]);
    const rec = (await pool.query('SELECT taken_at, taken_by FROM records WHERE id = $1', [id])).rows[0];
    expect(rec).toEqual({ taken_at: null, taken_by: null });
    const history = (await pool.query(
      `SELECT text FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'taken'`, [id])).rows;
    expect(history).toEqual([{ text: 'взято в работу' }]);
  });

  it('двое нажали одновременно — взял один, второй получил отказ', SLOW, async () => {
    const id = await write(bots.line, `${RUN}5`, 'Срочно');
    const results = await Promise.allSettled([
      takeTicket(id, { userId: users.a, role: 'member' }),
      takeTicket(id, { userId: users.b, role: 'member' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(await assignees(id)).toHaveLength(1);
  });

  it('ответ клиента в «Ждёт клиента» возвращает обращение в работу и сообщает исполнителю', SLOW, async () => {
    const sender = `${RUN}6`;
    const id = await write(bots.line, sender, 'Не работает');
    await takeTicket(id, { userId: users.b, role: 'member' });
    await setStatus(id, 'waiting', users.b);

    expect(await write(bots.line, sender, 'Проверил — всё так же')).toBe(id);
    expect(await statusKey(id)).toBe('in_progress');
    expect((await notes(id, 'client_message')).map((n) => n.user_id)).toEqual([users.b]);
  });

  it('«Решено» недавно — то же обращение снова в работе; «Закрыто» — новое обращение', SLOW, async () => {
    const sender = `${RUN}7`;
    const id = await write(bots.line, sender, 'Проблема');
    await takeTicket(id, { userId: users.a, role: 'member' });
    await setStatus(id, 'resolved', users.a);
    expect(await write(bots.line, sender, 'Спасибо, но снова сломалось')).toBe(id);
    expect(await statusKey(id)).toBe('in_progress');

    await setStatus(id, 'closed', users.a);
    const next = await write(bots.line, sender, 'Новый вопрос');
    expect(next).not.toBe(id);
    // Новое обращение помнит прежнее: связь «продолжение» и строка в ленте.
    const link = await pool.query(`SELECT 1 FROM record_links WHERE from_id = $1 AND to_id = $2 AND kind = 'followup'`, [next, id]);
    expect(link.rowCount).toBe(1);
    const note = (await pool.query(
      `SELECT text FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'followup'`, [next])).rows[0];
    expect(note?.text).toBe(`продолжение обращения №${id}`);
  });

  it('SLA: обращение никто не взял — о просрочке узнаёт вся линия', SLOW, async () => {
    const id = await write(bots.line, `${RUN}8`, 'Ждём ответа');
    // Срок — в далёком прошлом: свип берёт самые старые просрочки пачкой.
    await pool.query(`UPDATE records SET sla_deadline_at = '2000-01-01' WHERE id = $1`, [id]);
    await slaTick();
    const breached = await notes(id, 'sla');
    expect(breached.map((n) => n.user_id).sort()).toEqual([users.a, users.b].sort());
    expect(breached[0]?.text).toContain('никто не взял');
  });

  it('SLA: ничьё и после напоминания линии — руководителям один раз, в ленте пометка (жучок №208)', SLOW, async () => {
    const id = await write(bots.line, `${RUN}11`, 'Никто не берёт');
    await pool.query(`UPDATE records SET sla_deadline_at = '2000-01-01' WHERE id = $1`, [id]);
    await slaTick();
    const scheduled = (await pool.query('SELECT sla_escalate_at FROM records WHERE id = $1', [id])).rows[0];
    expect(scheduled.sla_escalate_at).not.toBeNull();
    // Руководителю не сообщают, пока не прошёл ещё один срок.
    expect((await notes(id, 'sla')).map((n) => n.user_id)).not.toContain(users.boss);

    await pool.query(`UPDATE records SET sla_escalate_at = now() - interval '1 minute' WHERE id = $1`, [id]);
    await slaTick();
    const escalated = (await notes(id, 'sla')).filter((n) => n.text.includes('после напоминания линии'));
    expect(escalated.map((n) => n.user_id)).toContain(users.boss);
    expect(escalated.map((n) => n.user_id)).not.toContain(users.a);
    const row = (await pool.query('SELECT sla_escalate_at, sla_escalated_at FROM records WHERE id = $1', [id])).rows[0];
    expect(row.sla_escalate_at).toBeNull();
    expect(row.sla_escalated_at).not.toBeNull();
    const note = (await pool.query(
      `SELECT text FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'sla_escalation'`, [id])).rows[0];
    expect(note?.text).toContain('сообщено руководителям');

    await slaTick();
    expect((await notes(id, 'sla')).filter((n) => n.text.includes('после напоминания линии'))).toHaveLength(escalated.length);
  });

  it('SLA: обращение взяли до срока эскалации — руководителей не тревожат', SLOW, async () => {
    const id = await write(bots.line, `${RUN}12`, 'Возьмите меня');
    await pool.query(`UPDATE records SET sla_deadline_at = '2000-01-01' WHERE id = $1`, [id]);
    await slaTick();
    await takeTicket(id, { userId: users.a, role: 'member' });
    await pool.query(`UPDATE records SET sla_escalate_at = now() - interval '1 minute' WHERE id = $1`, [id]);
    await slaTick();
    expect((await notes(id, 'sla')).filter((n) => n.text.includes('после напоминания линии'))).toEqual([]);
    const row = (await pool.query('SELECT sla_escalate_at, sla_escalated_at FROM records WHERE id = $1', [id])).rows[0];
    expect([row.sla_escalate_at, row.sla_escalated_at]).toEqual([null, null]);
  });

  it('SLA: повторный выбор того же статуса не отодвигает срок и не отменяет эскалацию (GitLab #52)', SLOW, async () => {
    const id = await write(bots.line, `${RUN}21`, 'Тот же статус ещё раз');
    await pool.query(`UPDATE records SET sla_deadline_at = '2000-01-01' WHERE id = $1`, [id]);
    await slaTick();
    const sla = async () => (await pool.query(
      'SELECT sla_deadline_at, sla_notified_at, sla_escalate_at, status_since FROM records WHERE id = $1', [id])).rows[0];
    const before = await sla();
    expect(before.sla_notified_at).not.toBeNull();
    expect(before.sla_escalate_at).not.toBeNull();

    // «Новое» → «Новое»: было — срок на час вперёд, флаг линии гас, эскалация молча отменялась.
    await setStatus(id, 'new', users.boss, { role: 'admin' });
    expect(await sla()).toEqual(before);

    await pool.query(`UPDATE records SET sla_escalate_at = now() - interval '1 minute' WHERE id = $1`, [id]);
    await slaTick();
    const escalated = (await notes(id, 'sla')).filter((n) => n.text.includes('после напоминания линии'));
    expect(escalated.map((n) => n.user_id)).toContain(users.boss);
  });

  it('объединение: влитое обращение закрыто, без срока SLA и эскалации, след — в ленте цели (GitLab #90)', SLOW, async () => {
    const target = await write(bots.line, `${RUN}22`, 'Основное обращение');
    const source = await write(bots.line, `${RUN}23`, 'Дубль');
    // Один клиент: обращения разных клиентов не объединяются (records-merge.ts).
    await pool.query(
      'UPDATE records SET contact_id = (SELECT contact_id FROM records WHERE id = $2) WHERE id = $1', [source, target]);
    await pool.query(`UPDATE records SET sla_deadline_at = '2000-01-01' WHERE id = $1`, [source]);
    await slaTick();
    expect((await pool.query('SELECT sla_escalate_at FROM records WHERE id = $1', [source])).rows[0].sla_escalate_at).not.toBeNull();

    await mergeRecords(source, target, { userId: users.boss, role: 'admin', isStaff: true });

    const row = (await pool.query(
      `SELECT s.key, s.active, r.sla_deadline_at, r.sla_escalate_at
         FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1`, [source])).rows[0];
    expect(row).toMatchObject({ key: 'closed', active: false, sla_deadline_at: null, sla_escalate_at: null });
    const trace = await pool.query(
      `SELECT 1 FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'merge' AND (payload->>'fromId')::bigint = $2`,
      [target, source]);
    expect(trace.rowCount).toBe(1);
  });

  it('«На удаление» — ни напоминания линии, ни эскалации руководителям (GitLab #90)', SLOW, async () => {
    const id = await write(bots.line, `${RUN}24`, 'Помечено на удаление');
    await pool.query(
      `UPDATE records SET delete_requested_at = now(), sla_deadline_at = '2000-01-01' WHERE id = $1`, [id]);
    await slaTick();
    expect(await notes(id, 'sla')).toEqual([]);

    // Даже если линии уже сообщили до пометки — руководителей не тревожим.
    await pool.query(
      `UPDATE records SET sla_notified_at = now(), sla_escalate_at = now() - interval '1 minute' WHERE id = $1`, [id]);
    await slaTick();
    expect(await notes(id, 'sla')).toEqual([]);
    expect((await pool.query('SELECT sla_escalated_at FROM records WHERE id = $1', [id])).rows[0].sla_escalated_at).toBeNull();
  });

  it('автораспределение: обращение сразу получает самый свободный оператор, линию не тревожат; одновременные — разным', SLOW, async () => {
    await saveDistribution(ACC, 'auto', 0);
    try {
      const [first, second] = await Promise.all([
        write(bots.auto, `${RUN}9`, 'Первый клиент'),
        write(bots.auto, `${RUN}10`, 'Второй клиент'),
      ]);
      const got = [...await assignees(first!), ...await assignees(second!)].sort();
      expect(got).toEqual([users.d, users.e].sort());
      expect(await notes(first!, 'ticket_new')).toEqual([]);
      const assigned = await notes(first!, 'assigned');
      expect(assigned).toHaveLength(1);
      expect(assigned[0]?.text).toContain(`Вам назначено обращение №${first}`);
      expect(await statusKey(first!)).toBe('new');

      const owner = (await assignees(first!))[0]!;
      const taken = await takeTicket(first!, { userId: owner, role: 'member' });
      expect(taken.reactionSeconds).toBeGreaterThanOrEqual(0);
      expect(await statusKey(first!)).toBe('in_progress');
    } finally {
      await saveDistribution(ACC, 'queue', 0);
    }
  });
});
