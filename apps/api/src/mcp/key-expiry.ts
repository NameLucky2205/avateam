import { intlLocale, t, zonedTimeToInstant } from '@avateam/shared';
import { z } from 'zod';

/*
 * Срок действия API-ключей MCP.
 *
 * Было: ключ жил вечно. У учёток агентов роль администратора, и забытый на
 * чужой машине ключ давал полный доступ без конца.
 * Стало: у каждого ключа есть expires_at; выдают его с выбранным сроком
 * (по умолчанию 90 дней), просроченный ключ не проходит аутентификацию,
 * за 7 дней до конца владелец ключа и администраторы получают уведомление.
 * Почему: решение владельца от 16.10.2026, задача №60679 — роль администратора
 * у агентов остаётся, но бессрочных ключей больше нет.
 *
 * Здесь только чистые функции: их проверяют юнит-тесты без базы.
 */

const DAY_MS = 86_400_000;

/** Сроки, которые предлагает форма выдачи. Любой другой — через дату. */
export const KEY_TTL_OPTIONS_DAYS = [30, 90, 180, 365] as const;
export const DEFAULT_KEY_TTL_DAYS = 90;
/** Дальше года ключ не выдаём: срок нужен, чтобы ключ всё-таки кончался. */
export const MAX_KEY_TTL_DAYS = 365;
/** С какого остатка ключ подсвечивается в списке как истекающий. */
export const KEY_EXPIRING_SOON_DAYS = 14;
/** За сколько дней до конца шлём уведомление (один раз). */
export const KEY_NOTIFY_BEFORE_DAYS = 7;

/** Как задан срок: числом дней или датой «действует до» (YYYY-MM-DD). */
export interface KeyTtlInput {
  days?: number;
  until?: string;
}

export type KeyExpiryState = 'active' | 'expiring' | 'expired';

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Момент окончания действия ключа по выбранному сроку.
 *
 * Дата трактуется как «весь этот день включительно» в часовом поясе
 * организации: ключ «до 15.01.2027» работает до 23:59:59 пятнадцатого.
 * Ничего не выбрано — 90 дней. Прошлое и больше года — отказ 400.
 */
export function resolveKeyExpiry(input: KeyTtlInput, now: Date, timeZone: string): Date {
  if (input.days !== undefined && input.until !== undefined) {
    throw badRequest('Укажите срок ключа либо в днях, либо датой');
  }
  if (input.until !== undefined) return expiryFromDate(input.until, now, timeZone);
  const days = input.days ?? DEFAULT_KEY_TTL_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_KEY_TTL_DAYS) {
    throw badRequest(t('Срок ключа — от 1 до {max} дней', { max: MAX_KEY_TTL_DAYS }));
  }
  return new Date(now.getTime() + days * DAY_MS);
}

function expiryFromDate(until: string, now: Date, timeZone: string): Date {
  const m = DATE_RE.exec(until.trim());
  if (!m) throw badRequest('Дата окончания ключа — в формате ГГГГ-ММ-ДД');
  let at: Date;
  try {
    at = zonedTimeToInstant(timeZone, Number(m[1]), Number(m[2]), Number(m[3]), 23, 59, 59);
  } catch {
    throw badRequest('Некорректная дата окончания ключа');
  }
  if (Number.isNaN(at.getTime())) throw badRequest('Некорректная дата окончания ключа');
  if (at.getTime() <= now.getTime()) throw badRequest('Дата окончания ключа уже прошла');
  // Сутки запаса: «ровно через год» по дате не должно отбиваться из-за часов.
  if (at.getTime() > now.getTime() + (MAX_KEY_TTL_DAYS + 1) * DAY_MS) {
    throw badRequest(t('Ключ выдаётся не больше чем на {max} дней', { max: MAX_KEY_TTL_DAYS }));
  }
  return at;
}

/** Ключ просрочен? Граница — сам момент окончания: в эту секунду уже нет. */
export function isKeyExpired(expiresAt: Date | string | null, now: Date): boolean {
  if (expiresAt == null) return false;
  const at = new Date(expiresAt).getTime();
  return Number.isNaN(at) ? true : at <= now.getTime();
}

/** Состояние для списка ключей: обычный, истекающий (≤14 дней) или истёкший. */
export function keyExpiryState(expiresAt: Date | string | null, now: Date): KeyExpiryState {
  if (isKeyExpired(expiresAt, now)) return 'expired';
  if (expiresAt == null) return 'active';
  const left = new Date(expiresAt).getTime() - now.getTime();
  return left <= KEY_EXPIRING_SOON_DAYS * DAY_MS ? 'expiring' : 'active';
}

/** Пора ли слать предупреждение: до конца ≤7 дней, ключ ещё жив и о нём не сообщали. */
export function shouldWarnKeyExpiry(
  expiresAt: Date | string, notifiedAt: Date | string | null, now: Date
): boolean {
  if (notifiedAt != null) return false;
  if (isKeyExpired(expiresAt, now)) return false;
  return new Date(expiresAt).getTime() - now.getTime() <= KEY_NOTIFY_BEFORE_DAYS * DAY_MS;
}

/** «15.01.2027» — дата с годом в поясе организации, для текста уведомления. */
export function formatKeyDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat(intlLocale(), {
    timeZone, day: '2-digit', month: '2-digit', year: 'numeric',
  }).format(at);
}

/**
 * Тело запроса выдачи/продления: дни (форма предлагает 30/90/180/365,
 * допустимо 1–365) или дата «до». Ничего не передано — 90 дней.
 */
export const keyTtlSchema = z.object({
  ttlDays: z.number().int().min(1).max(MAX_KEY_TTL_DAYS).optional(),
  expiresOn: z.string().regex(DATE_RE, 'Дата в формате ГГГГ-ММ-ДД').optional(),
});

/** Тело запроса → вход resolveKeyExpiry. */
export function ttlOf(body: z.infer<typeof keyTtlSchema>): KeyTtlInput {
  return {
    ...(body.ttlDays !== undefined ? { days: body.ttlDays } : {}),
    ...(body.expiresOn !== undefined ? { until: body.expiresOn } : {}),
  };
}
