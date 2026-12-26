import { describe, expect, it } from 'vitest';
import { bypassConnect } from '../db.js';
import { DUE_OUTBOX_SQL, claimForSend, stopQueued } from '../email/outbox-send.js';

/**
 * Задержка отправки (10.11.2026): письмо ждёт в «Исходящих» заданное время, и
 * его можно остановить. Остановить нельзя письмо, которое отправка уже забрала:
 * иначе «остановлено» говорили бы о письме, ушедшем к получателю.
 *
 * Живая база (CI): всё в одной транзакции, в конце ROLLBACK. now() внутри
 * транзакции постоянен — сроки задаём относительно него.
 */
describe('«Исходящие»: ожидание, отправка и «Остановить»', () => {
  it('письмо ждёт срока, отправка забирает его один раз, забранное не останавливается', async () => {
    const c = await bypassConnect();
    try {
      await c.query('BEGIN');
      const tag = `outbox-hold-${Date.now()}`;
      const user = Number((await c.query(
        "INSERT INTO users(account_id, login, name) VALUES (1, $1, 'Test') RETURNING id", [tag],
      )).rows[0].id);
      const box = Number((await c.query(
        'INSERT INTO email_mailboxes(account_id, user_id, email_address) VALUES (1, $1, $2) RETURNING id',
        [user, `${tag}@test.invalid`],
      )).rows[0].id);
      const queue = async (folder: string, sendIn: string | null): Promise<number> => Number((await c.query(
        `INSERT INTO email_messages(account_id, mailbox_id, folder, direction, from_email, to_addrs, subject, body_text, next_send_at)
         VALUES (1, $1, $2, 'out', $3, '[{"email":"client@test.invalid"}]'::jsonb, $4, 'тело',
                 CASE WHEN $5::text IS NULL THEN NULL ELSE now() + $5::interval END)
         RETURNING id`,
        [box, folder, `${tag}@test.invalid`, tag, sendIn],
      )).rows[0].id);
      const due = async (): Promise<number[]> =>
        (await c.query(DUE_OUTBOX_SQL, [1000])).rows.map((r) => Number(r.id));

      // Ждёт 30 секунд: отправке не положено, остановить можно.
      const held = await queue('outbox', '30 seconds');
      expect(await due()).not.toContain(held);
      expect(await claimForSend(c, held)).toBe(false);

      // Срок настал: отправка забирает письмо ровно один раз.
      await c.query("UPDATE email_messages SET next_send_at = now() - interval '1 second' WHERE id = $1", [held]);
      expect(await due()).toContain(held);
      expect(await claimForSend(c, held)).toBe(true);
      expect(await claimForSend(c, held)).toBe(false);
      expect(await due()).not.toContain(held);

      // Забранное письмо уже уходит — «Остановить» честно отказывает.
      expect(await stopQueued(c, box, held)).toBe('sending');
      expect((await c.query('SELECT folder FROM email_messages WHERE id = $1', [held])).rows[0].folder).toBe('outbox');

      // Отметка брошена (процесс упал посреди отправки): письмо снова в очереди.
      await c.query("UPDATE email_messages SET send_claimed_at = now() - interval '11 minutes' WHERE id = $1", [held]);
      expect(await due()).toContain(held);

      // Ожидающее письмо останавливается и возвращается в «Черновики» без следов очереди.
      const waiting = await queue('outbox', '30 seconds');
      expect(await stopQueued(c, box, waiting)).toBe('stopped');
      const back = (await c.query(
        `SELECT folder, next_send_at, send_claimed_at, send_attempts, send_error
           FROM email_messages WHERE id = $1`, [waiting],
      )).rows[0];
      expect(back).toMatchObject({ folder: 'drafts', next_send_at: null, send_claimed_at: null, send_attempts: 0, send_error: null });
      expect(await due()).not.toContain(waiting);

      // Уже отправленное, не своё и несуществующее — свои ответы.
      const sent = await queue('sent', null);
      expect(await stopQueued(c, box, sent)).toBe('sent');
      expect(await stopQueued(c, box, waiting)).toBe('gone');
      expect(await stopQueued(c, box + 1_000_000, held)).toBe('missing');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  }, 60_000);
});
