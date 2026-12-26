// Пояс сотрудника для фоновых задач почты (приём, автоответ, предупреждения).
//
// Фон идёт без контекста запроса, поэтому читаем в обход RLS — только пояс
// одного пользователя и его аккаунта, ничего больше.

import { DEFAULT_TIMEZONE, isValidTimezone } from '@avateam/shared';
import { bypassQuery } from '../db.js';

/** Личный пояс сотрудника, иначе пояс аккаунта, иначе UTC. */
export async function ownerTimezone(userId: number): Promise<string> {
  const row = (await bypassQuery(
    `SELECT NULLIF(btrim(u.timezone), '') AS personal, NULLIF(btrim(a.timezone), '') AS org
       FROM users u JOIN accounts a ON a.id = u.account_id WHERE u.id = $1`,
    [userId]
  )).rows[0] as { personal: string | null; org: string | null } | undefined;
  const tz = [row?.personal, row?.org].find((z): z is string => !!z && isValidTimezone(z));
  return tz ?? DEFAULT_TIMEZONE;
}
