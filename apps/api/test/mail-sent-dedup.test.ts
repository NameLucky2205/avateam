import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ParsedMail } from 'mailparser';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { saveSyncResult, type ImapSyncRow } from '../src/email/imap-accounts.js';
import { insertSentCopy } from '../src/email/imap-sent.js';

/**
 * #60721 на живой базе: копия из «Отправленных» сервера против письма,
 * отправленного из ERP, переписка и курсор папки (0145).
 */
const SLOW = { timeout: 60000 };
const MARK = `SENTSYNC-${Date.now()}`;
const own = `${MARK.toLowerCase()}@owner.test`;
let acc: number;
let userId: number;
let mailboxId: number;
let imapId: number;
let inboundId: number;
let row: ImapSyncRow;

/** Письмо в форме разбора mailparser — ровно те поля, что читает приём. */
function parsed(fields: Partial<ParsedMail>): ParsedMail {
  return {
    from: { value: [{ address: own, name: 'Владелец' }], html: '', text: own },
    to: { value: [{ address: 'client@client.test', name: 'Клиент' }], html: '', text: '' },
    subject: 'Re: Вопрос', text: 'Ответ', html: false, date: new Date('2026-10-16T09:00:00Z'),
    headers: new Map(), attachments: [], headerLines: [],
    ...fields,
  } as ParsedMail;
}

async function rowsWithMessageId(messageId: string): Promise<Array<Record<string, unknown>>> {
  return (await pool.query(
    `SELECT id, folder, direction, is_read AS "isRead", thread_id AS "threadId",
            in_reply_to AS "inReplyTo", category, imap_account_id AS "imapAccountId"
       FROM email_messages WHERE mailbox_id=$1 AND message_id=$2`,
    [mailboxId, messageId]
  )).rows as Array<Record<string, unknown>>;
}

beforeAll(async () => {
  acc = await accountId();
  userId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Sent','Tester') RETURNING id`,
    [acc, `${MARK}-user`]
  )).rows[0].id as number;
  mailboxId = (await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address, display_name)
     VALUES ($1,$2,$3,'Sent Tester') RETURNING id`,
    [acc, userId, `${MARK.toLowerCase()}@avateam.ru`]
  )).rows[0].id as number;
  imapId = (await pool.query(
    `INSERT INTO email_imap_accounts (account_id, user_id, imap_host, imap_user)
     VALUES ($1,$2,'imap.test.invalid',$3) RETURNING id`,
    [acc, userId, own]
  )).rows[0].id as number;
  // Письмо клиента во «Входящих» — на него отвечают из Outlook.
  inboundId = (await pool.query(
    `INSERT INTO email_messages
       (account_id, mailbox_id, folder, direction, from_name, from_email, to_addrs, cc_addrs, bcc_addrs,
        subject, body_text, is_read, thread_id, message_id)
     VALUES ($1,$2,'inbox','in','Клиент','client@client.test','[]','[]','[]','Вопрос','?',TRUE,$3,$4)
     RETURNING id`,
    [acc, mailboxId, `<root-${MARK}@client.test>`, `<q-${MARK}@client.test>`]
  )).rows[0].id as number;
  // Письмо, отправленное из ERP: Message-ID записан при отправке (outbox-send).
  await pool.query(
    `INSERT INTO email_messages
       (account_id, mailbox_id, folder, direction, from_name, from_email, to_addrs, cc_addrs, bcc_addrs,
        subject, body_text, is_read, thread_id, message_id, sent_at)
     VALUES ($1,$2,'sent','out','Владелец',$3,'[]','[]','[]','Счёт','текст',TRUE,$4,$4,now())`,
    [acc, mailboxId, own, `<erp-${MARK}@owner.test>`]
  );
  row = {
    id: imapId, accountId: acc, userId, mailboxId,
    imapHost: 'imap.test.invalid', imapPort: 993, imapUser: own, imapPass: '', useSsl: true,
    folder: 'INBOX', spamFolder: '', spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
    lastUid: 0, uidValidity: null, authType: 'password', lastSyncAt: null,
    supportLine: false, supportTeamId: null,
    sentFolder: null, sentLastUid: 0, sentUidValidity: null, appendSent: false,
  };
}, 60000);

afterAll(async () => {
  await pool.query(`DELETE FROM email_messages WHERE mailbox_id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM email_imap_accounts WHERE id=$1`, [imapId]);
  await pool.query(`DELETE FROM email_mailboxes WHERE id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM users WHERE id=$1`, [userId]);
});

describe('«Отправленные» сервера на живой базе', () => {
  it('копия письма, отправленного из ERP, второй строкой не ложится', SLOW, async () => {
    const id = `<erp-${MARK}@owner.test>`;
    expect(await insertSentCopy(row, mailboxId, parsed({ messageId: id, subject: 'Счёт' }), 11)).toBe('duplicate');
    const rows = await rowsWithMessageId(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.imapAccountId).toBeNull(); // осталась строка ERP, а не копия
  });

  it('ответ из Outlook — в «Отправленных», прочитан, в переписке клиента', SLOW, async () => {
    const id = `<outlook-${MARK}@owner.test>`;
    const status = await insertSentCopy(row, mailboxId, parsed({
      messageId: id, inReplyTo: `<q-${MARK}@client.test>`,
      references: [`<root-${MARK}@client.test>`, `<q-${MARK}@client.test>`],
    }), 12);
    expect(status).toBe('inserted');
    const [copy] = await rowsWithMessageId(id);
    expect(copy).toMatchObject({
      folder: 'sent', direction: 'out', isRead: true,
      threadId: `<root-${MARK}@client.test>`, category: null,
    });
    expect(Number(copy?.inReplyTo)).toBe(inboundId);
    expect(Number(copy?.imapAccountId)).toBe(imapId);
    // Повторный проход той же папки — тоже без второй строки.
    expect(await insertSentCopy(row, mailboxId, parsed({ messageId: id }), 12)).toBe('duplicate');
    expect(await rowsWithMessageId(id)).toHaveLength(1);
  });

  it('курсор, найденная папка и время чтения «Отправленных» сохраняются', SLOW, async () => {
    const read = async () => (await pool.query(
      `SELECT sent_last_uid AS "lastUid", sent_uid_validity AS "uidValidity", sent_folder AS "folder",
              sent_synced_at AS "syncedAt", sent_error AS "error", append_sent AS "appendSent"
         FROM email_imap_accounts WHERE id=$1`, [imapId]
    )).rows[0] as { lastUid: number; uidValidity: number; folder: string | null; syncedAt: Date | null; error: string | null; appendSent: boolean };

    expect((await read()).appendSent).toBe(false); // по умолчанию копии на сервер не кладём

    await saveSyncResult(imapId, 0, null, { sent: {
      status: 'ok', inserted: 1, lastUid: 12, uidValidity: 77, discoveredFolder: 'INBOX.Sent', error: null,
    } });
    const ok = await read();
    expect(ok).toMatchObject({ lastUid: 12, uidValidity: 77, folder: 'INBOX.Sent', error: null });
    expect(ok.syncedAt).not.toBeNull();

    await saveSyncResult(imapId, 0, null, { sent: {
      status: 'error', inserted: 0, lastUid: 12, uidValidity: 77, discoveredFolder: 'Другая', error: '«Отправленные»: обрыв',
    } });
    const failed = await read();
    expect(failed).toMatchObject({ lastUid: 12, folder: 'INBOX.Sent', error: '«Отправленные»: обрыв' });
    expect(failed.syncedAt?.getTime()).toBe(ok.syncedAt?.getTime());

    // Проход упал целиком (до «Отправленных» не дошёл) — их поля не трогаем.
    await saveSyncResult(imapId, 0, 'IMAP: нет связи');
    expect((await read()).error).toBe('«Отправленные»: обрыв');
  });
});
