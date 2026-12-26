import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { listThreads, listMessages, type ListCursor, type MailViewer, type MailThread } from '../src/email/model.js';

/**
 * Порядок «Входящих» (01.12.2026). Было: переписки клиентов стояли выше всего
 * и копились с августа — 32 ветки закрывали сегодняшнюю почту, и владельцу
 * казалось, что письма с Outlook не приходят. Стало: сверху только то, что
 * человек закрепил звездой, остальное — по дате, новые первыми. Клиенты
 * собраны на своей полке «Клиенты».
 */
const SLOW = { timeout: 60000 };
const MARK = `ORDER-${Date.now()}`;
const CLIENT_EMAIL = `${MARK.toLowerCase()}@client.test`;
let acc: number;
let userId: number;
let mailboxId: number;
let contactId: number;
let viewer: MailViewer;

async function addMessage(key: string, from: string, at: string, starred = false): Promise<void> {
  await pool.query(
    `INSERT INTO email_messages
       (account_id, mailbox_id, folder, direction, from_name, from_email, to_addrs, cc_addrs, bcc_addrs,
        subject, body_text, is_read, is_starred, thread_id, message_id, sent_at)
     VALUES ($1, $2, 'inbox', 'in', $3, $4, '[]', '[]', '[]', $3, 'текст', FALSE, $5, $6, $6, $7::timestamptz)`,
    [acc, mailboxId, key, from, starred, `<${MARK}-${key}@order.test>`, at]
  );
}

beforeAll(async () => {
  acc = await accountId();
  userId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Order','Tester') RETURNING id`,
    [acc, `${MARK}-user`]
  )).rows[0].id as number;
  viewer = { userId, role: 'owner' };
  mailboxId = (await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address) VALUES ($1,$2,$3) RETURNING id`,
    [acc, userId, `${MARK.toLowerCase()}@avateam.ru`]
  )).rows[0].id as number;
  const contactType = (await pool.query(
    `SELECT id FROM object_types WHERE account_id = $1 AND key = 'contact' LIMIT 1`, [acc]
  )).rows[0].id as number;
  contactId = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, data) VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
    [acc, contactType, MARK, JSON.stringify({ email: CLIENT_EMAIL, group: 'Клиент' })]
  )).rows[0].id as number;

  await addMessage('client-old', CLIENT_EMAIL, '2026-08-05T15:19:00Z');
  await addMessage('pinned-old', 'boss@other.test', '2026-09-14T13:06:00Z', true);
  await addMessage('today', 'news@other.test', '2026-12-01T07:26:00Z');
  await addMessage('yesterday', 'friend@other.test', '2026-11-30T12:00:00Z');
}, 60000);

afterAll(async () => {
  await pool.query(`DELETE FROM email_messages WHERE mailbox_id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM email_mailboxes WHERE id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM records WHERE id=$1`, [contactId]);
  await pool.query(`DELETE FROM users WHERE id=$1`, [userId]);
});

const subjects = (rows: readonly { subject: string }[]): string[] => rows.map((r) => r.subject);

describe('порядок во «Входящих»', () => {
  it('переписки: закреплённая сверху, дальше по дате — клиент не обгоняет свежую почту', SLOW, async () => {
    const threads = await listThreads(viewer, 'inbox');
    expect(subjects(threads)).toEqual(['pinned-old', 'today', 'yesterday', 'client-old']);
    // Признак клиента по-прежнему отдаётся — по нему рисуется отметка «Клиент».
    expect(threads.find((t) => t.subject === 'client-old')?.isClient).toBe(true);
  });

  it('плоский список: тот же порядок', SLOW, async () => {
    expect(subjects(await listMessages(viewer, 'inbox'))).toEqual(['pinned-old', 'today', 'yesterday', 'client-old']);
  });

  it('полка «Клиенты» показывает клиентов', SLOW, async () => {
    const shelf = await listThreads(viewer, 'inbox', undefined, { kind: 'all' }, {
      ...(await import('../src/email/mail-query-filter.js')).EMPTY_FILTER, category: 'clients',
    });
    expect(subjects(shelf)).toEqual(['client-old']);
  });

  it('«Показать ещё» продолжает после закреплённой ветки без пропусков', SLOW, async () => {
    const all = await listThreads(viewer, 'inbox');
    const first: MailThread = all[0]!;
    const cursor: ListCursor = { pinned: first.starred, at: first.date, key: first.threadId };
    const rest = await listThreads(viewer, 'inbox', undefined, { kind: 'all' }, undefined, cursor);
    expect(subjects(rest)).toEqual(['today', 'yesterday', 'client-old']);
  });
});
