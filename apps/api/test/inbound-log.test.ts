import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { countInboundLog, listInboundLog, type InboundLogViewer } from '../src/channels/inbound-log.js';

/**
 * «Каналы → Входящие» (жучок №112): письмо клиента в ящик поддержки ложилось и
 * в ленту контакта, и в обращение, а полученное двумя сотрудниками — ещё и в
 * два ящика. Журнал показывал его дважды, и копия из обращения клиента без
 * «Работает у» выходила «Отправитель не определён». Счётчики считали страницу.
 */
const SLOW = { timeout: 60_000 };
const MARK = `INLOG-${Date.now()}-${Math.random().toString(36).slice(2)}`;
let acc: number;
let teamId: number;
let viewer: InboundLogViewer;
let personId: number;
let ticketId: number;
const users: number[] = [];

async function typeId(key: string): Promise<number> {
  return Number((await pool.query(
    'SELECT id FROM object_types WHERE account_id=$1 AND key=$2 LIMIT 1', [acc, key],
  )).rows[0].id);
}

async function mailbox(suffix: string): Promise<number> {
  const userId = Number((await pool.query(
    `INSERT INTO users (account_id, login, name) VALUES ($1, $2, $2) RETURNING id`, [acc, `${MARK}-${suffix}`],
  )).rows[0].id);
  users.push(userId);
  return Number((await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address) VALUES ($1, $2, $3) RETURNING id`,
    [acc, userId, `${MARK}-${suffix}@avateam.test`.toLowerCase()],
  )).rows[0].id);
}

async function letter(boxId: number, messageId: string, contactId: number | null): Promise<number> {
  return Number((await pool.query(
    `INSERT INTO email_messages (account_id, mailbox_id, direction, folder, from_email, subject, body_text,
                                 message_id, contact_id, sent_at)
     VALUES ($1, $2, 'in', 'inbox', 'client@example.test', $3, 'Настроено по варианту Б', $4, $5, now())
     RETURNING id`,
    [acc, boxId, `${MARK} письмо`, messageId, contactId],
  )).rows[0].id);
}

async function action(recordId: number, mailId: number, externalId: string | null = null): Promise<void> {
  await pool.query(
    `INSERT INTO record_actions (record_id, type, direction, channel, external_id, text, payload)
     VALUES ($1, 'email', 'in', 'email', $2, 'Настроено по варианту Б', $3::jsonb)`,
    [recordId, externalId, JSON.stringify({ messageId: mailId })],
  );
}

beforeAll(async () => {
  acc = await accountId();
  viewer = { userId: 0, role: 'admin', isStaff: true };
  teamId = Number((await pool.query(
    'INSERT INTO teams (account_id, name) VALUES ($1, $2) RETURNING id', [acc, `${MARK}-team`],
  )).rows[0].id);
  personId = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, team_id, title, data)
     VALUES ($1, $2, $3, 'Иванов Василий Васильевич', '{}'::jsonb) RETURNING id`,
    [acc, await typeId('contact'), teamId],
  )).rows[0].id);
  // Обращение клиента без организации: counterparty_id пуст, человек — в contact_id.
  ticketId = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, team_id, title, data, contact_id)
     VALUES ($1, $2, $3, $4, '{}'::jsonb, $5) RETURNING id`,
    [acc, await typeId('ticket'), teamId, `${MARK} обращение`, personId],
  )).rows[0].id);

  const support = await mailbox('support');
  const colleague = await mailbox('colleague');
  const rfcId = `<${MARK}-1@client.test>`;
  const inSupport = await letter(support, rfcId, personId);
  const inColleague = await letter(colleague, rfcId, personId);
  await action(personId, inSupport);
  await action(personId, inColleague);
  await action(ticketId, inSupport, rfcId);
  // Другое письмо того же клиента — отдельная строка журнала.
  await action(personId, await letter(support, `<${MARK}-2@client.test>`, personId));
}, SLOW.timeout);

afterAll(async () => {
  await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [[personId, ticketId]]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[ticketId, personId]]);
  await pool.query('DELETE FROM email_mailboxes WHERE user_id = ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM teams WHERE id = $1', [teamId]);
});

describe('журнал входящих', () => {
  it('одно письмо — одна строка, из обращения, с известным отправителем', SLOW, async () => {
    const rows = await listInboundLog(viewer, { channel: 'email', teamId }, 100);
    expect(rows).toHaveLength(2);
    const ticketRow = rows.find((r) => r.recordId === ticketId);
    expect(ticketRow?.contactId).toBe(personId);
    expect(ticketRow?.contactTitle).toBe('Иванов Василий Васильевич');
    expect(rows.every((r) => r.contactTitle !== null)).toBe(true);
  });

  it('счётчики — по всему журналу и без повторов, а не по странице', SLOW, async () => {
    const page = await listInboundLog(viewer, { channel: null, teamId }, 1);
    expect(page).toHaveLength(1);
    expect(await countInboundLog(viewer, { channel: null, teamId })).toEqual({ all: 2, byChannel: { email: 2 } });
  });
});
