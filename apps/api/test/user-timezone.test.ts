import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassQuery, pool } from '../src/db.js';
import { accountTimezone } from '../src/metamodel.js';
import { getTimePreferences, saveTimePreferences, userTimezone } from '../src/user-timezone.js';
import type { Viewer } from '../src/records.js';

const marker = `TIMEZONE-${Date.now()}`;
let first: Viewer;
let second: Viewer;
let foreignUserId: number;
let foreignAccountId: number;

beforeAll(async () => {
  const users = await pool.query<{ id: number }>(
    `INSERT INTO users (account_id, login, name, role, status)
     VALUES (1,$1,'Первый','member','active'), (1,$2,'Второй','member','active') RETURNING id`,
    [`${marker}-first`, `${marker}-second`],
  );
  first = { userId: users.rows[0]!.id, role: 'member', isStaff: true };
  second = { userId: users.rows[1]!.id, role: 'member', isStaff: true };
  const foreign = await bypassQuery<{ id: number }>('INSERT INTO accounts(name) VALUES($1) RETURNING id', [marker]);
  foreignAccountId = foreign.rows[0]!.id;
  const user = await bypassQuery<{ id: number }>(
    `INSERT INTO users (account_id, login, name, role, status) VALUES($1,$2,'Другой аккаунт','member','active') RETURNING id`,
    [foreignAccountId, `${marker}-foreign`],
  );
  foreignUserId = user.rows[0]!.id;
}, 60_000);

afterAll(async () => {
  if (first && second) await pool.query('DELETE FROM users WHERE id=ANY($1::int[])', [[first.userId, second.userId]]);
  if (foreignAccountId) {
    await bypassQuery('DELETE FROM users WHERE account_id=$1', [foreignAccountId]);
    await bypassQuery('DELETE FROM accounts WHERE id=$1', [foreignAccountId]);
  }
}, 60_000);

describe('основной часовой пояс пользователя', () => {
  it('наследует организацию, когда личный пояс не выбран', async () => {
    const prefs = await getTimePreferences(first);
    expect(prefs.personalTimeZone).toBeNull();
    expect(prefs.timeZone).toBe(await accountTimezone());
  });

  it('пользователи выбирают разные пояса и не меняют чужую настройку', async () => {
    await saveTimePreferences(first, 'Asia/Yakutsk');
    await saveTimePreferences(second, 'Europe/Moscow');
    expect(await userTimezone(first.userId)).toBe('Asia/Yakutsk');
    expect(await userTimezone(second.userId)).toBe('Europe/Moscow');
  });

  it('сброс личного пояса снова наследует организацию', async () => {
    const prefs = await saveTimePreferences(first, null);
    expect(prefs.personalTimeZone).toBeNull();
    expect(prefs.timeZone).toBe(prefs.organizationTimeZone);
  });

  it('отвергает неизвестный пояс и сохраняет прежнее значение', async () => {
    await expect(saveTimePreferences(second, 'Unknown/Timezone')).rejects.toMatchObject({ status: 400 });
    expect(await userTimezone(second.userId)).toBe('Europe/Moscow');
  });

  it('не читает и не изменяет настройку пользователя другого аккаунта', async () => {
    const foreign = { ...first, userId: foreignUserId };
    await expect(getTimePreferences(foreign)).rejects.toMatchObject({ status: 404 });
    await expect(saveTimePreferences(foreign, 'Asia/Yakutsk')).rejects.toMatchObject({ status: 404 });
    expect((await bypassQuery<{ timezone: string | null }>('SELECT timezone FROM users WHERE id=$1', [foreignUserId])).rows[0]?.timezone).toBeNull();
  });
});
