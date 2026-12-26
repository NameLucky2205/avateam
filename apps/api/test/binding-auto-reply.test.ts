import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { queueAutoReply } from '../src/email/auto-reply.js';
import { resolveBinding } from '../src/email/bindings.js';
import { createTestTask } from './task-fixture.js';

/**
 * Авто-ответ email-привязки.
 *
 * Раньше config привязки объявлял notifySender и честно признавался, что это
 * заглушка: переключатель был, работы за ним не стояло. Теперь ответ уходит
 * по-настоящему — и потому важнее всего две вещи, без которых такое включать
 * нельзя: он однократный и он не отвечает сам себе. Два робота, отвечающие
 * друг другу, разгоняются в бесконечную переписку за минуты.
 */
const MARK = `AREPLY-${Date.now()}`;
const SENDER = `${MARK}-klient@example.com`.toLowerCase();

let accountId: number;
let recordId: number;
let mailboxAddress: string;
let bindingId: number;

async function repliesTo(sender: string): Promise<number> {
  const row = (await pool.query(
    `SELECT count(*)::int AS n FROM email_messages
      WHERE folder = 'outbox' AND to_addrs @> $1::jsonb`,
    [JSON.stringify([{ email: sender }])]
  )).rows[0] as { n: number };
  return row.n;
}

beforeAll(async () => {
  accountId = (await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id;
  recordId = (await createTestTask(`${MARK}-запись`) as { id: number }).id;

  mailboxAddress = (await pool.query(
    'SELECT email_address FROM email_mailboxes WHERE account_id = $1 ORDER BY id LIMIT 1',
    [accountId]
  )).rows[0].email_address;

  bindingId = (await pool.query(
    `INSERT INTO email_bindings (account_id, target_type, target_id, address, config, is_active)
     VALUES ($1, 'record', $2, $3, $4::jsonb, TRUE) RETURNING id`,
    [accountId, recordId, `${MARK}-inbox@example.com`.toLowerCase(),
     JSON.stringify({ autoReply: { subject: `${MARK}-ответ`, text: 'Обращение принято.' } })]
  )).rows[0].id;
});

afterAll(async () => {
  await pool.query('DELETE FROM email_binding_auto_replies WHERE binding_id = $1', [bindingId]);
  await pool.query('DELETE FROM email_bindings WHERE id = $1', [bindingId]);
  await pool.query(`DELETE FROM email_messages WHERE subject LIKE $1 || '%'`, [MARK]);
  await pool.query('DELETE FROM record_actions WHERE record_id = $1', [recordId]);
  await pool.query('DELETE FROM records WHERE id = $1', [recordId]);
});

const config = { subject: `${MARK}-ответ`, text: 'Обращение принято.' };

function request(sender: string, address = mailboxAddress): Parameters<typeof queueAutoReply>[0] {
  return { bindingId, bindingAddress: address, sender, config };
}

describe('авто-ответ привязки', () => {
  it('настройка доезжает до приёма письма', async () => {
    const bound = await resolveBinding(`${MARK}-inbox@example.com`, SENDER);
    expect(bound?.autoReply?.text).toBe('Обращение принято.');
    expect(bound?.bindingId).toBe(bindingId);
  });

  it('первый ответ ставится в очередь', async () => {
    expect(await queueAutoReply(request(SENDER))).toBeNull();
    expect(await repliesTo(SENDER)).toBe(1);
  });

  it('второй раз тому же адресу — молчим', async () => {
    expect(await queueAutoReply(request(SENDER))).toBe('уже отвечали недавно');
    expect(await repliesTo(SENDER)).toBe(1); // второго письма не появилось
  });

  it('другому адресу отвечаем', async () => {
    const other = `${MARK}-drugoy@example.com`.toLowerCase();
    expect(await queueAutoReply(request(other))).toBeNull();
    expect(await repliesTo(other)).toBe(1);
  });

  it('сам себе не отвечаем — это гарантированная петля', async () => {
    expect(await queueAutoReply(request(mailboxAddress))).toBe('письмо от самого себя');
    expect(await repliesTo(mailboxAddress)).toBe(0);
  });

  it('без отправителя отвечать некому', async () => {
    expect(await queueAutoReply(request(''))).toBe('нет адреса отправителя');
  });

  it('адрес без почтового ящика отвечать не может', async () => {
    // Ответ уходит с адреса привязки: нет ящика — нет и отправителя.
    const res = await queueAutoReply(request(`${MARK}-kto@example.com`, 'nomailbox@example.com'));
    expect(res).toBe('у адреса привязки нет почтового ящика');
  });

  it('прошедшее окно тишины снова разрешает ответ', async () => {
    await pool.query(
      `UPDATE email_binding_auto_replies SET sent_at = now() - INTERVAL '25 hours'
        WHERE binding_id = $1 AND sender = $2`,
      [bindingId, SENDER]
    );
    expect(await queueAutoReply(request(SENDER))).toBeNull();
    expect(await repliesTo(SENDER)).toBe(2);
  });
});
