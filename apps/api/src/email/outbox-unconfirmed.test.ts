import { expect, it, vi } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { getMessage, retrySend, stopSend } from './model.js';
import { DUE_OUTBOX_SQL, sendQueuedMessage } from './outbox-send.js';
import * as provider from './provider.js';
import * as accounts from './external-accounts.js';

it('после потери подтверждения истёкшая блокировка не разрешает повтор или возврат в черновики', async () => {
  const c = await runWithAccount(1, () => pool.connect());
  try {
    await c.query('BEGIN');
    // Все чтения и записи обработчика остаются в одной тестовой транзакции.
    vi.spyOn(pool, 'query').mockImplementation((sql, params) => c.query(sql, params));
    vi.spyOn(accounts, 'defaultExternalSmtp').mockResolvedValue(null);
    const send = vi.fn<provider.MailProvider['send']>().mockRejectedValueOnce(new Error('Соединение прервано после DATA'));
    vi.spyOn(provider, 'getMailProvider').mockReturnValue({ send });

    const tag = `outbox-ack-${Date.now()}`;
    const userId = Number((await c.query(
      "INSERT INTO users(account_id, login, name) VALUES (1,$1,'Test') RETURNING id", [tag],
    )).rows[0].id);
    const viewer = { userId, role: 'member' };
    const mailboxId = (await c.query(
      'INSERT INTO email_mailboxes(account_id, user_id, email_address) VALUES (1,$1,$2) RETURNING id',
      [userId, `${tag}@example.test`],
    )).rows[0].id;
    const id = Number((await c.query(
      `INSERT INTO email_messages(account_id, mailbox_id, folder, direction, from_email, to_addrs, subject, body_text, next_send_at)
       VALUES (1,$1,'outbox','out',$2,'[{"email":"client@example.test"}]'::jsonb,$3,'Тест',now()) RETURNING id`,
      [mailboxId, `${tag}@example.test`, tag],
    )).rows[0].id);

    await sendQueuedMessage(id);
    expect(send).toHaveBeenCalledOnce();
    const mid = send.mock.calls[0]![0].messageId;
    expect(mid).toBeTruthy();
    await c.query("UPDATE email_messages SET send_claimed_at=now()-interval '11 minutes' WHERE id=$1", [id]);
    expect((await c.query(DUE_OUTBOX_SQL, [1000])).rows.map(r => Number(r.id))).not.toContain(id);
    await expect(retrySend(viewer, id)).rejects.toMatchObject({ status: 409 });
    await expect(stopSend(viewer, id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('проверьте доставку') });
    await sendQueuedMessage(id);
    expect(send).toHaveBeenCalledOnce();
    expect(await getMessage(viewer, id)).toMatchObject({ folder: 'outbox', deliveryUnconfirmed: true });
    expect((await c.query('SELECT message_id, next_send_at FROM email_messages WHERE id=$1', [id])).rows[0])
      .toEqual({ message_id: mid, next_send_at: null });
  } finally {
    vi.restoreAllMocks();
    await c.query('ROLLBACK');
    c.release();
  }
}, 30_000);
