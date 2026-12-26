import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { createUser, ensureMailbox } from '../src/users.js';

/**
 * Ящик и имя пользователя с логином-почтой (жучок №234).
 *
 * Было: форма подставляла адрес «логин@avateam.ru», сервер принимал его без
 * проверки, и у логина-почты выходил ящик «a@b.c@avateam.ru»; имя и фамилия,
 * обе равные почте, давали подпись «a@b.c a@b.c».
 */
const SLOW = { timeout: 60000 };
const STAMP = Date.now();
const created: number[] = [];

afterAll(async () => {
  try {
    await pool.query('DELETE FROM email_mailboxes WHERE user_id = ANY($1)', [created]);
    await pool.query('DELETE FROM users WHERE id = ANY($1)', [created]);
  } catch { /* уборка — best effort */ }
  await pool.end();
}, SLOW.timeout);

async function mailboxOf(userId: number): Promise<{ email: string; displayName: string | null }> {
  return (await pool.query(
    'SELECT email_address AS email, display_name AS "displayName" FROM email_mailboxes WHERE user_id = $1',
    [userId])).rows[0];
}

describe('пользователь с логином-почтой', () => {
  it('ящик по умолчанию — user<id>@avateam.ru, фамилия-повтор не сохраняется', SLOW, async () => {
    const login = `qa${STAMP}@mail.example.com`;
    const u = await createUser({ login, password: 'secret-123', name: login, surname: login, email: login, createMailbox: true });
    created.push(u.id);
    expect(u.surname).toBe('');
    const box = await mailboxOf(u.id);
    expect(box.email).toBe(`user${u.id}@avateam.ru`);
    expect(box.displayName).toBe(login);
  });

  it('введённый адрес с двумя «@» — 400, пользователь не создаётся', SLOW, async () => {
    const login = `qb${STAMP}@mail.example.com`;
    await expect(createUser({
      login, password: 'secret-123', name: 'Проверка', createMailbox: true, mailboxAddress: `${login}@avateam.ru`,
    })).rejects.toMatchObject({ status: 400 });
    const left = (await pool.query('SELECT id FROM users WHERE login = $1', [login])).rows;
    expect(left).toHaveLength(0);
  });

  it('«Завести ящик» тоже проверяет введённый адрес', SLOW, async () => {
    const u = await createUser({ login: `qc${STAMP}`, password: 'secret-123', name: 'Проверка', createMailbox: false });
    created.push(u.id);
    await expect(ensureMailbox(u.id, 'a@b.c@avateam.ru')).rejects.toMatchObject({ status: 400 });
    expect((await ensureMailbox(u.id, `QC${STAMP}@avateam.ru`)).email).toBe(`qc${STAMP}@avateam.ru`);
  });
});
