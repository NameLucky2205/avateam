import { afterAll, describe, expect, it } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { setPermissions } from '../src/permissions.js';
import { recordHistory, type Viewer } from '../src/records.js';
import { mergeRecords } from '../src/records-merge.js';
import { testActorId } from './task-fixture.js';

/**
 * Объединение записей на живой базе (правила без базы — src/records-merge.test.ts).
 *
 * Было: источник удалялся навсегда любым, кто видит обе записи, — без права на
 * удаление; ссылка на источник как на контрагента роняла запрос в 500, а
 * обращения разных клиентов сливались, и ответ уходил чужому клиенту.
 *
 * Песочница помечена MARK. Обращения живут во втором аккаунте: свой тип
 * «ticket» в общем аккаунте тестов изменил бы приём сообщений в соседних
 * наборах (ingestInbound выбирает тип обращений по ключу «ticket»).
 */
const SLOW = { timeout: 60000 };
const MARK = `MERGE-${Date.now()}`;
const recordIds: number[] = [];
const userIds: number[] = [];

async function makeType(): Promise<{ id: number; key: string }> {
  const key = `${MARK}_type`;
  const id = (await pool.query(
    `INSERT INTO object_types (account_id, key, name, base) VALUES ($1,$2,'MERGE MARK','task') RETURNING id`,
    [await accountId(), key]
  )).rows[0].id as number;
  return { id: Number(id), key };
}

async function makeRecord(typeId: number, title: string, authorId: number, counterpartyId: number | null = null): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, counterparty_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [await accountId(), typeId, `${MARK} ${title}`, authorId, counterpartyId]
  )).rows[0].id);
  recordIds.push(id);
  return id;
}

async function makeMember(): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,'Объединяющий','member') RETURNING id`,
    [await accountId(), `${MARK}-member`]
  )).rows[0].id);
  userIds.push(id);
  return id;
}

const comment = (recordId: number, authorId: number, text: string) =>
  pool.query(`INSERT INTO record_actions (record_id, author_id, type, text) VALUES ($1,$2,'comment',$3)`, [recordId, authorId, text]);
const exists = async (id: number) => ((await pool.query('SELECT 1 FROM records WHERE id=$1 AND deleted_at IS NULL', [id])).rowCount ?? 0) > 0;
/** Источник объединения — в Корзине с пометкой, куда присоединён. */
const mergedInto = async (id: number) => (await pool.query(
  `SELECT (data->>'_mergedInto')::bigint AS into FROM records WHERE id=$1 AND deleted_at IS NOT NULL`, [id])).rows[0]?.into ?? null;
const actionsOf = async (id: number) => (await pool.query(
  'SELECT type, author_id AS "authorId", text, payload FROM record_actions WHERE record_id=$1 ORDER BY id', [id]
)).rows as Array<{ type: string; authorId: number | null; text: string | null; payload: Record<string, unknown> }>;
const statusOf = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);

describe('объединение записей: права, ссылки, след в истории', () => {
  let type: { id: number; key: string };
  let member: Viewer;
  let owner: Viewer;
  let source = 0;
  let target = 0;

  it('без права правки цели — 403, источник цел', SLOW, async () => {
    type = await makeType();
    member = { userId: await makeMember(), role: 'member', isStaff: true };
    owner = { userId: await testActorId(), role: 'owner', isStaff: true };
    source = await makeRecord(type.id, 'дубль', member.userId);
    target = await makeRecord(type.id, 'основная', member.userId);
    await comment(source, member.userId, 'первое сообщение');
    await comment(source, member.userId, 'второе сообщение');

    await setPermissions(type.key, [{ role: 'member', canView: true, canCreate: true, canEdit: false, canDelete: false }]);
    expect(await statusOf(mergeRecords(source, target, member))).toBe(403);
    expect(await exists(source)).toBe(true);
    expect(await actionsOf(source)).toHaveLength(2);
  });

  it('без права удаления (жучок №172): лента переезжает, источник не удалён, а помечен «На удаление»', SLOW, async () => {
    // По умолчанию у member нет права удаления — права не расширяем.
    await setPermissions(type.key, [{ role: 'member', canView: true, canCreate: true, canEdit: true, canDelete: false }]);
    await expect(mergeRecords(source, target, member))
      .resolves.toEqual({ ok: true, targetId: target, movedActions: 2, source: 'delete_requested' });
    expect(await exists(source)).toBe(true);
    const mark = (await pool.query(
      `SELECT delete_requested_at AS at, delete_requested_by AS by, (data->>'_mergedInto')::bigint AS into FROM records WHERE id=$1`,
      [source])).rows[0];
    expect(mark.at).not.toBeNull();
    expect(Number(mark.by)).toBe(member.userId);
    expect(Number(mark.into)).toBe(target);
    expect((await actionsOf(source)).map((a) => a.text)).toEqual([`присоединил запись к #${target} и поставил её на удаление`]);
    expect((await actionsOf(target)).map((a) => a.text))
      .toEqual(['первое сообщение', 'второе сообщение', `присоединил запись #${source} «${MARK} дубль»`]);
  });

  it('с правами правки и удаления — источник в Корзину, в истории цели след объединения', SLOW, async () => {
    await setPermissions(type.key, [{ role: 'member', canView: true, canCreate: true, canEdit: true, canDelete: true }]);
    source = await makeRecord(type.id, 'второй дубль', member.userId);
    target = await makeRecord(type.id, 'вторая основная', member.userId);
    await comment(source, member.userId, 'первое сообщение');
    await comment(source, member.userId, 'второе сообщение');
    // Запись, ссылающаяся на источник как на контрагента, переезжает на цель (раньше — 409).
    const holder = await makeRecord(type.id, 'ссылается', owner.userId, source);
    await expect(mergeRecords(source, target, member)).resolves.toEqual({ ok: true, targetId: target, movedActions: 2, source: 'trashed' });
    expect(await exists(source)).toBe(false);
    expect(Number(await mergedInto(source))).toBe(target);
    const ref = (await pool.query('SELECT counterparty_id FROM records WHERE id=$1', [holder])).rows[0];
    expect(Number(ref.counterparty_id)).toBe(target);
    await pool.query('UPDATE records SET counterparty_id=NULL WHERE id=$1', [holder]);

    const actions = await actionsOf(target);
    expect(actions.map((a) => a.text)).toEqual(['первое сообщение', 'второе сообщение', `присоединил запись #${source} «${MARK} второй дубль»`]);
    expect(actions[2]).toMatchObject({ type: 'system', authorId: member.userId, payload: { kind: 'merge', fromId: source } });
    // GitLab #99: перенесённое помечено источником, собственный след цели — нет.
    expect(actions.slice(0, 2).map((a) => Number(a.payload?.mergedFrom))).toEqual([source, source]);
    expect(actions[2]!.payload).not.toHaveProperty('mergedFrom');

    const history = await recordHistory(target, member);
    expect(history[0]).toMatchObject({ kind: 'merge', authorId: member.userId, text: `присоединил запись #${source} «${MARK} второй дубль»` });
  });
});

describe('объединение обращений', () => {
  it('для объединения нужен один клиент и право вести оба обращения (#91)', SLOW, async () => {
    const acc = Number((await bypassQuery(`INSERT INTO accounts (name) VALUES ($1) RETURNING id`, [`${MARK}-acc`])).rows[0].id);
    const type = async (key: string, base: string) => Number((await bypassQuery(
      `INSERT INTO object_types (account_id, key, name, base) VALUES ($1,$2,$2,$3) RETURNING id`, [acc, key, base]
    )).rows[0].id);
    const contactType = await type(`${MARK}_contact`, 'contact');
    const ticketType = await type('ticket', 'task');
    const user = Number((await bypassQuery(
      `INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,'Поддержка','owner') RETURNING id`, [acc, `${MARK}-support`]
    )).rows[0].id);
    // Клиент обращения — человек: contact_id (0131).
    const rec = async (typeId: number, title: string, contactId: number | null = null) => Number((await bypassQuery(
      `INSERT INTO records (account_id, object_type_id, title, contact_id) VALUES ($1,$2,$3,$4) RETURNING id`,
      [acc, typeId, `${MARK} ${title}`, contactId]
    )).rows[0].id);
    const [alice, bob] = [await rec(contactType, 'Алиса'), await rec(contactType, 'Борис')];
    const [fromAlice, fromBob, againAlice] = [
      await rec(ticketType, 'вопрос Алисы', alice), await rec(ticketType, 'вопрос Бориса', bob), await rec(ticketType, 'ещё Алиса', alice),
    ];
    const support: Viewer = { userId: user, role: 'owner', isStaff: true };

    const refused = await runWithAccount(acc, () => mergeRecords(fromAlice, fromBob, support)).catch((e: Error & { status?: number }) => e);
    expect(refused).toMatchObject({ status: 400 });
    expect((refused as Error).message).toContain('обращения разных клиентов');

    await expect(runWithAccount(acc, () => mergeRecords(againAlice, fromAlice, support)))
      .resolves.toMatchObject({ ok: true, targetId: fromAlice });

    const operator: Viewer = {
      userId: Number((await bypassQuery(
        `INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,'Оператор','member') RETURNING id`,
        [acc, `${MARK}-operator`],
      )).rows[0].id),
      role: 'member',
      isStaff: true,
    };
    const source = await rec(ticketType, 'дубль Алисы', alice);
    const target = await rec(ticketType, 'основное обращение Алисы', alice);
    await runWithAccount(acc, async () => {
      await setPermissions('ticket', [{ role: 'member', canView: true, canCreate: true, canEdit: true, canDelete: true }]);
      await pool.query(
        `INSERT INTO record_assignees (record_id, user_id, role) VALUES
          ($1, $3, 'assignee'), ($2, $3, 'assignee'), ($1, $4, 'participant'), ($2, $4, 'assignee')`,
        [source, target, user, operator.userId],
      );
      await comment(source, user, 'До объединения');
      // В первом направлении оператор не ведёт источник, в обратном — цель.
      for (const [from, to] of [[source, target], [target, source]] as const) {
        await expect(mergeRecords(from, to, operator)).rejects.toMatchObject({
          status: 403, message: expect.stringContaining('Поддержка'),
        });
      }
      expect(await exists(source)).toBe(true);
      expect(await exists(target)).toBe(true);
      expect(await actionsOf(source)).toHaveLength(1);
      expect(await actionsOf(target)).toHaveLength(0);

      await pool.query(
        `UPDATE record_assignees SET role = 'assignee' WHERE record_id = $1 AND user_id = $2`,
        [source, operator.userId],
      );
      await expect(mergeRecords(source, target, operator)).resolves.toMatchObject({ ok: true, targetId: target });
      expect((await actionsOf(target))[0]?.text).toBe('До объединения');
    });
  });
});

afterAll(async () => {
  // Записи — первыми: с ними уходят лента и исполнители, на которые ссылаются пользователи.
  try {
    if (recordIds.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [recordIds]);
    await pool.query(`DELETE FROM object_permissions WHERE object_type_id IN (SELECT id FROM object_types WHERE key LIKE $1 || '%')`, [MARK]);
    await pool.query(`DELETE FROM object_types WHERE key LIKE $1 || '%'`, [MARK]);
    if (userIds.length) await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [userIds]);
  } catch { /* уборка не должна ронять прогон */ }
  try {
    const acc = (await bypassQuery(`SELECT id FROM accounts WHERE name = $1`, [`${MARK}-acc`])).rows[0]?.id;
    if (acc != null) {
      await bypassQuery('DELETE FROM records WHERE account_id=$1', [acc]);
      await bypassQuery('DELETE FROM users WHERE account_id=$1', [acc]);
      await bypassQuery('DELETE FROM object_permissions WHERE account_id=$1', [acc]);
      await bypassQuery('DELETE FROM object_types WHERE account_id=$1', [acc]);
      await bypassQuery('DELETE FROM accounts WHERE id=$1', [acc]);
    }
  } catch { /* уборка не должна ронять прогон */ }
});
