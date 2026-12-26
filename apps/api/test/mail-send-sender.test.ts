import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { sendMessage, saveDraft, getMessage, type MailViewer } from '../src/email/model.js';

/**
 * Аудит почты 16.10.2026, H2: у человека один ящик отправки без отметки «по
 * умолчанию» — письмо без явно выбранного ящика не находило отправителя и
 * уходило в офлайн-заглушку с пометкой «Отправлено».
 *
 * Здесь — что единственный ящик выбирается сам, и что вложения пересылаемого
 * письма переходят в черновик пересылки (H3).
 */
const SLOW = { timeout: 60000 };
const MARK = `SENDER-${Date.now()}`;
let acc: number;
let userId: number;
let mailboxId: number;
let viewer: MailViewer;

beforeAll(async () => {
  acc = await accountId();
  userId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Send','Tester') RETURNING id`,
    [acc, `${MARK}-user`]
  )).rows[0].id as number;
  viewer = { userId, role: 'member' };
  mailboxId = (await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address, display_name)
     VALUES ($1,$2,$3,'Send Tester') RETURNING id`,
    [acc, userId, `${MARK.toLowerCase()}@avateam.ru`]
  )).rows[0].id as number;
  // Один внешний ящик отправки, отметки «по умолчанию» нет.
  await pool.query(
    `INSERT INTO email_external_accounts
       (account_id, user_id, from_name, from_email, smtp_host, smtp_port, smtp_user, smtp_pass, is_default)
     VALUES ($1,$2,'Отдел продаж',$3,'smtp.test.invalid',587,'u','',false)`,
    [acc, userId, `${MARK.toLowerCase()}@client-box.test`]
  );
}, 60000);

afterAll(async () => {
  await pool.query(`DELETE FROM email_messages WHERE mailbox_id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM email_external_accounts WHERE user_id=$1`, [userId]);
  await pool.query(`DELETE FROM email_mailboxes WHERE id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM users WHERE id=$1`, [userId]);
});

describe('ящик отправки без явного выбора', () => {
  it('единственный ящик отправки выбирается сам — письмо уходит с его адреса', SLOW, async () => {
    const sent = await sendMessage(viewer, { to: 'client@example.test', subject: 'Счёт', text: 'Добрый день' });
    expect(sent.folder).toBe('outbox');
    expect(sent.from.email).toBe(`${MARK.toLowerCase()}@client-box.test`);
  });
});

describe('пересылка с вложениями', () => {
  it('черновик пересылки получает вложения исходного письма, повторное сохранение их не возвращает', SLOW, async () => {
    const src = (await pool.query(
      `INSERT INTO email_messages
         (account_id, mailbox_id, folder, direction, from_name, from_email,
          to_addrs, cc_addrs, bcc_addrs, subject, body_text, is_read)
       VALUES ($1,$2,'inbox','in','К','k@example.test','[]','[]','[]','С файлом','текст',TRUE) RETURNING id`,
      [acc, mailboxId]
    )).rows[0].id as number;
    await pool.query(
      `INSERT INTO email_attachments (message_id, filename, mime_type, size_bytes, storage_key, sha256)
       VALUES ($1,'akt.pdf','application/pdf',12,'aa/bb/test-key','test-sha')`,
      [src]
    );

    const draft = await saveDraft(viewer, { to: '', subject: 'Fwd: С файлом', text: '', forwardOf: src });
    const withFiles = await getMessage(viewer, draft.id);
    expect(withFiles?.attachments.map((a) => a.filename)).toEqual(['akt.pdf']);

    await pool.query(`DELETE FROM email_attachments WHERE message_id=$1`, [draft.id]);
    await saveDraft(viewer, { to: '', subject: 'Fwd: С файлом', text: 'ещё', draftId: draft.id, forwardOf: src });
    expect((await getMessage(viewer, draft.id))?.attachments).toEqual([]);
  });
});
