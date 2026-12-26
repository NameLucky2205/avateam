import { isValidTimezone, resolveUserTimeZone } from '@avateam/shared';
import { clientTimeZone } from './client-timezone.js';
import { pool } from './db.js';
import { accountId, accountTimezone } from './metamodel.js';
import type { Viewer } from './records.js';

export interface TimePreferences {
  timeZone: string;
  personalTimeZone: string | null;
  organizationTimeZone: string;
}

/**
 * Личный пояс важнее организации; организация на умолчании UTC уступает поясу
 * браузера из запроса — как в интерфейсе. Окружение сервера время пользователя
 * не определяет.
 */
export async function getTimePreferences(viewer: Pick<Viewer, 'userId'>): Promise<TimePreferences> {
  const acc = await accountId();
  const result = await pool.query<{ timezone: string | null }>(
    'SELECT timezone FROM users WHERE account_id=$1 AND id=$2', [acc, viewer.userId],
  );
  const user = result.rows[0];
  if (!user) throw Object.assign(new Error('Пользователь не найден'), { status: 404 });
  const raw = user.timezone?.trim() ?? '';
  const personalTimeZone = raw && isValidTimezone(raw) ? raw : null;
  const organizationTimeZone = await accountTimezone();
  const timeZone = resolveUserTimeZone({
    personal: personalTimeZone, organization: organizationTimeZone, client: clientTimeZone(),
  });
  return { timeZone, personalTimeZone, organizationTimeZone };
}

export async function userTimezone(userId: number): Promise<string> {
  return (await getTimePreferences({ userId })).timeZone;
}

/** Меняется только настройка владельца сессии, а не переданный клиентом userId. */
export async function saveTimePreferences(viewer: Viewer, personalTimeZone: string | null): Promise<TimePreferences> {
  const zone = personalTimeZone?.trim() ?? null;
  if (zone !== null && (!zone || zone.length > 100 || !isValidTimezone(zone))) {
    throw Object.assign(new Error('Укажите действительный часовой пояс'), { status: 400 });
  }
  const result = await pool.query(
    'UPDATE users SET timezone=$3 WHERE account_id=$1 AND id=$2 RETURNING id',
    [await accountId(), viewer.userId, zone],
  );
  if (!result.rows[0]) throw Object.assign(new Error('Пользователь не найден'), { status: 404 });
  return getTimePreferences(viewer);
}

/**
 * Пояс для дат без времени в сроке и начале записи: день — в поясе того, кто
 * правит (личный → организация → браузер). Без актора (импорт, фоновые задачи)
 * и для учётки, которой нет, — организация с поясом браузера, если он пришёл.
 */
export async function datesTimeZone(actorId: number | null): Promise<string> {
  if (actorId != null) {
    try {
      return await userTimezone(actorId);
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e;
    }
  }
  return resolveUserTimeZone({ personal: null, organization: await accountTimezone(), client: clientTimeZone() });
}
