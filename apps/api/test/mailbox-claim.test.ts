import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { ensureMailbox } from '../src/users.js';

/**
 * Аудит почты 16.10.2026, M13 — на настоящей базе: адрес по логину нового
 * сотрудника уже занят ящиком другого. Раньше ON CONFLICT … DO UPDATE
 * RETURNING отдавал новому сотруднику ЧУЖОЙ ящик (и переписывал имя владельца).
 */
const SLOW = { timeout: 60000 };
const MARK = `claim${Date.now()}`;
let acc: number;
let ownerId: number;
let newcomerId: number;

beforeAll(async () => {
  acc = await accountId();
  ownerId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Старый','Владелец') RETURNING id`,
    [acc, `${MARK}-owner`]
  )).rows[0].id as number;
  newcomerId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Новый','Сотрудник') RETURNING id`,
    [acc, MARK]
  )).rows[0].id as number;
  await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address, display_name)
     VALUES ($1,$2,$3,'Старый Владелец')`,
    [acc, ownerId, `${MARK}@avateam.ru`]
  );
}, 60000);

afterAll(async () => {
  await pool.query(`DELETE FROM email_mailboxes WHERE user_id = ANY($1::bigint[])`, [[ownerId, newcomerId]]);
  await pool.query(`DELETE FROM users WHERE id = ANY($1::bigint[])`, [[ownerId, newcomerId]]);
});

describe('ящик нового сотрудника при занятом адресе', () => {
  it('получает свой запасной адрес, чужой ящик и имя владельца не трогаются', SLOW, async () => {
    const got = await ensureMailbox(newcomerId);
    expect(got.email).toBe(`user${newcomerId}@avateam.ru`);

    const owner = (await pool.query(
      `SELECT user_id AS "userId", display_name AS "displayName" FROM email_mailboxes WHERE email_address = $1`,
      [`${MARK}@avateam.ru`]
    )).rows[0] as { userId: number; displayName: string };
    expect(Number(owner.userId)).toBe(ownerId);
    expect(owner.displayName).toBe('Старый Владелец');
  });

  it('адрес, введённый вручную и занятый другим, — 409', SLOW, async () => {
    await pool.query(`DELETE FROM email_mailboxes WHERE user_id = $1`, [newcomerId]);
    await expect(ensureMailbox(newcomerId, `${MARK}@avateam.ru`)).rejects.toMatchObject({ status: 409 });
  });
});
