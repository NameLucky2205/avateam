import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { DUE_OUTBOX_SQL, sendQueuedMessage, stopQueued } from '../src/email/outbox-send.js';
import { retrySend } from '../src/email/model.js';
import { getMailProvider, type MailSendOpts } from '../src/email/provider.js';

vi.mock('../src/email/provider.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/email/provider.js')>(),
  getMailProvider: vi.fn(),
}));

let account: number;
let user: number;
let box: number;
const tag = 'qa-outbound-' + Date.now();
const address = tag + '@example.test';
const send = vi.fn<(options: MailSendOpts) => Promise<{messageId: string}>>();

beforeAll(async () => {
  vi.mocked(getMailProvider).mockReturnValue({ send });
  account = await accountId();
  user = Number((await pool.query(
    'INSERT INTO users (account_id,login,name) VALUES ($1,$2,$2) RETURNING id', [account, tag])).rows[0].id);
  box = Number((await pool.query(
    'INSERT INTO email_mailboxes (account_id,user_id,email_address) VALUES ($1,$2,$3) RETURNING id', [account, user, address])).rows[0].id);
});
afterEach(() => {
  vi.restoreAllMocks();
  send.mockReset();
  vi.mocked(getMailProvider).mockReturnValue({ send });
});
afterAll(async () => {
  await pool.query('DELETE FROM email_messages WHERE mailbox_id=$1', [box]);
  await pool.query('DELETE FROM email_mailboxes WHERE id=$1', [box]);
  await pool.query('DELETE FROM users WHERE id=$1', [user]);
});

async function queued(): Promise<number> {
  const row = (await pool.query(
    `INSERT INTO email_messages (account_id,mailbox_id,folder,direction,from_email,subject,body_text,to_addrs,next_send_at)
     VALUES ($1,$2,'outbox','out',$3,'Ответ','Проверка','[{"email":"client@example.test"}]',now()) RETURNING id`,
    [account, box, address])).rows[0];
  return Number(row.id);
}

async function state(id: number) {
  return (await pool.query('SELECT folder,message_id,next_send_at,send_attempts,send_error FROM email_messages WHERE id=$1', [id])).rows[0];
}

describe('передача в почтовый транспорт', () => {
  it('пока идёт подготовка, письмо остаётся в отправке, без признака утраты подтверждения', async () => {
    const id = await queued();
    await pool.query('UPDATE email_messages SET send_claimed_at=now() WHERE id=$1', [id]);
    expect(await stopQueued(pool, box, id)).toBe('sending');
    expect((await state(id)).folder).toBe('outbox');
    expect(send).not.toHaveBeenCalled();
  });
  it('подтверждение SMTP и сбой отметки sent не разрешают вторую отправку после истечения захвата', async () => {
    const id = await queued();
    send.mockImplementationOnce(async opts => {
      expect((await state(id)).message_id).toBe(opts.messageId);
      vi.spyOn(pool, 'query').mockRejectedValueOnce(new Error('Сбой фиксации отправки'));
      return { messageId: opts.messageId! };
    });
    await expect(sendQueuedMessage(id)).rejects.toThrow('Сбой фиксации отправки');
    await pool.query("UPDATE email_messages SET send_claimed_at=now()-interval '11 minutes' WHERE id=$1", [id]);
    expect((await pool.query(DUE_OUTBOX_SQL, [1000])).rows.map(r => Number(r.id))).not.toContain(id);
    expect(await stopQueued(pool, box, id)).toBe('unconfirmed');
    await expect(retrySend({ userId: user, role: 'member' }, id)).rejects.toMatchObject({status: 409});
    await sendQueuedMessage(id);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await state(id)).toMatchObject({ folder: 'outbox', next_send_at: null });
  });
  it('при неизвестном ответе транспорт не вызывается повторно', async () => {
    const id = await queued();
    send.mockRejectedValueOnce(new Error('socket disconnected'));
    await sendQueuedMessage(id);
    expect(await state(id)).toMatchObject({ send_error: expect.stringContaining('Проверьте доставку'), next_send_at: null });
    await sendQueuedMessage(id);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('ручной повтор доступен и после последнего явного отказа, и при прерванной подготовке', async () => {
    const id = await queued();
    await pool.query("UPDATE email_messages SET send_attempts=9 WHERE id=$1", [id]);
    send.mockRejectedValueOnce(Object.assign(new Error('SMTP 550'), { responseCode: 550 }));
    await sendQueuedMessage(id);
    expect(await state(id)).toMatchObject({ send_attempts: 10, next_send_at: null });
    await retrySend({ userId: user, role: 'member' }, id);
    await pool.query("UPDATE email_messages SET send_claimed_at=now()-interval '11 minutes' WHERE id=$1", [id]);
    await retrySend({ userId: user, role: 'member' }, id);
    send.mockImplementationOnce(async opts => ({ messageId: opts.messageId! }));
    await sendQueuedMessage(id);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await state(id)).toMatchObject({ folder: 'sent' });
  });
  it('явный отказ SMTP допускает повтор, два обработчика после него дают одну доставку', async () => {
    const id = await queued();
    send.mockRejectedValueOnce(Object.assign(new Error('SMTP 451'), {responseCode: 451}));
    await sendQueuedMessage(id);
    expect(await state(id)).toMatchObject({ send_error: 'SMTP 451', send_attempts: 1, next_send_at: expect.anything() });
    await retrySend({ userId: user, role: 'member' }, id);
    send.mockImplementationOnce(async opts => ({ messageId: opts.messageId! }));
    await Promise.all([sendQueuedMessage(id), sendQueuedMessage(id)]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await state(id)).toMatchObject({ folder: 'sent', send_error: null });
  });
});
