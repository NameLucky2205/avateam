import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { listThreads, listMessages, type ListCursor, type MailViewer, type MailThread, type MailMessage } from '../src/email/model.js';

/**
 * Аудит почты 16.10.2026, M11: список отдавал 100 последних веток, остальные
 * были недостижимы. Здесь — «Показать ещё»: курсор по последней строке
 * страницы, без пропусков и повторов, и при одинаковой дате.
 */
const SLOW = { timeout: 60000 };
const MARK = `PAGE-${Date.now()}`;
const TOTAL = 105;
let acc: number;
let userId: number;
let mailboxId: number;
let viewer: MailViewer;

beforeAll(async () => {
  acc = await accountId();
  userId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Page','Tester') RETURNING id`,
    [acc, `${MARK}-user`]
  )).rows[0].id as number;
  viewer = { userId, role: 'member' };
  mailboxId = (await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address) VALUES ($1,$2,$3) RETURNING id`,
    [acc, userId, `${MARK.toLowerCase()}@avateam.ru`]
  )).rows[0].id as number;
  // Каждые пять писем — с одной и той же датой: курсор обязан различать их по ключу.
  await pool.query(
    `INSERT INTO email_messages
       (account_id, mailbox_id, folder, direction, from_name, from_email, to_addrs, cc_addrs, bcc_addrs,
        subject, body_text, is_read, thread_id, message_id, sent_at)
     SELECT $1, $2, 'inbox', 'in', 'Отправитель', 'sender@page.test', '[]', '[]', '[]',
            'Письмо ' || g, 'текст', TRUE, '<' || $3 || '-' || g || '@page.test>', '<' || $3 || '-' || g || '@page.test>',
            timestamptz '2026-10-01 10:00:00+00' + make_interval(mins => g / 5)
       FROM generate_series(1, $4) g`,
    [acc, mailboxId, MARK, TOTAL]
  );
}, 60000);

afterAll(async () => {
  await pool.query(`DELETE FROM email_messages WHERE mailbox_id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM email_mailboxes WHERE id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM users WHERE id=$1`, [userId]);
});

const threadCursor = (t: MailThread): ListCursor => ({ pinned: t.starred, at: t.date, key: t.threadId });
const messageCursor = (m: MailMessage): ListCursor => ({ pinned: m.starred, at: m.date, key: String(m.id) });

describe('«Показать ещё» в списке почты', () => {
  it('ветки: вторая страница продолжает первую без пропусков и повторов', SLOW, async () => {
    const first = await listThreads(viewer, 'inbox');
    expect(first).toHaveLength(100);
    const second = await listThreads(viewer, 'inbox', undefined, { kind: 'all' }, undefined, threadCursor(first[99]!));
    expect(second).toHaveLength(TOTAL - 100);
    const ids = [...first, ...second].map((t) => t.threadId);
    expect(new Set(ids).size).toBe(TOTAL);
  });

  it('плоский список: то же по письмам', SLOW, async () => {
    const first = await listMessages(viewer, 'inbox');
    expect(first).toHaveLength(100);
    const second = await listMessages(viewer, 'inbox', undefined, { kind: 'all' }, undefined, messageCursor(first[99]!));
    expect(second).toHaveLength(TOTAL - 100);
    expect(new Set([...first, ...second].map((m) => m.id)).size).toBe(TOTAL);
  });
});
