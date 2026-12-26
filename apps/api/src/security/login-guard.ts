import type { Request } from 'express';
import { bypassQuery, type Db } from '../db.js';

/** Журнал пишется в обход RLS; тест передаёт своё соединение в транзакции. */
const bypassDb: Db = { query: (text, params) => bypassQuery(text, params) };

// Харденинг входа (PlanFix §безопасность / §6.x access). Только аддитивные
// проверки поверх существующего потока логина — контракт входа не меняется.
//
// Аудит best-effort; сбой проверки доступа закрывает вход до восстановления БД.

/** Допустимые события журнала auth_audit. */
export type AuthEvent =
  | 'two_factor_enabled'
  | 'two_factor_disabled'
  | 'login_success'
  | 'login_failed'
  | 'logout'
  | 'locked'
  | 'ip_blocked'
  // Смена пароля владельцем учётной записи: в журнале входов это важное
  // событие — по нему видно, кто и когда сменил доступ, и не подбирали ли его.
  | 'password_changed'
  | 'password_change_failed'
  // Смена e-mail в профиле (#287): требует текущий пароль и отзывает другие сессии.
  | 'email_changed'
  | 'email_change_failed'
  // Прослушивание записи разговора (152-ФЗ, #299).
  | 'call_recording_played'
  // Повышение или смена роли: кто и кому её изменил — вопрос безопасности того
  // же порядка, что и вход. Раньше это не записывалось нигде.
  | 'role_changed'
  // Завершение сессий (жучок №233): своей одной, своих остальных, всех
  // сессий сотрудника администратором.
  | 'session_revoked'
  | 'sessions_revoked_others'
  | 'sessions_revoked_by_admin';

/** Контекст события входа для записи в журнал. */
export interface AuthEventContext {
  login: string;
  ip: string;
  accountId?: number | null;
  userAgent?: string | null;
  /** Подробности события: кто изменил, что было и что стало. */
  details?: Record<string, unknown>;
}

// Порог блокировки: ≥ MAX_FAILED неуспешных попыток за RATE_WINDOW_MINUTES
// с одного IP → вход временно заблокирован. Блокировка только по логину
// позволяла постороннему запереть чужую учётную запись с другого адреса.
const MAX_FAILED = 10;
const RATE_WINDOW_MINUTES = 15;

/**
 * Безопасно извлечь клиентский IP из запроса. Учитываем IPv4-mapped IPv6
 * (префикс ::ffff:) и пустые значения. Не доверяем заголовкам без trust proxy —
 * берём то, что Express уже вычислил в req.ip.
 */
export function clientIp(req: Request): string {
  const raw = typeof req.ip === 'string' && req.ip ? req.ip : '';
  if (!raw) return '';
  // IPv4-mapped IPv6: ::ffff:203.0.113.7 → 203.0.113.7
  const mapped = raw.startsWith('::ffff:') ? raw.slice('::ffff:'.length) : raw;
  return mapped.trim();
}

/**
 * Записать событие входа в auth_audit. Best-effort: любая ошибка БД глотается
 * (логируется в console.error), чтобы аудит не ломал основной поток логина.
 * db — соединение, в котором писать (по умолчанию — в обход RLS).
 */
export async function recordAuthEvent(event: AuthEvent, ctx: AuthEventContext, db?: Db): Promise<void> {
  try {
    await (db ?? bypassDb).query(
      `INSERT INTO auth_audit (account_id, login, ip, event, user_agent, details)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [ctx.accountId ?? null, ctx.login || null, ctx.ip || null, event, ctx.userAgent ?? null,
       JSON.stringify(ctx.details ?? {})]
    );
  } catch (err) {
    console.error('[login-guard] recordAuthEvent failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * true, если за последние RATE_WINDOW_MINUTES накопилось ≥ MAX_FAILED событий
 * 'login_failed' с данного IP. Ошибка БД даёт 503, а не отключает защиту.
 */
export async function isLoginRateLimited(login: string, ip: string): Promise<boolean> {
  if (!ip) throw Object.assign(new Error('Не удалось определить адрес входа'), { status: 503 });
  try {
    const r = await bypassQuery(
      `SELECT count(*)::int AS n
         FROM auth_audit
        WHERE event = 'login_failed'
          AND created_at >= now() - make_interval(mins => $1::int)
          AND ip = $2`,
      [RATE_WINDOW_MINUTES, ip]
    );
    const n = (r.rows[0] as { n: number } | undefined)?.n ?? 0;
    return n >= MAX_FAILED;
  } catch (err) {
    console.error('[login-guard] isLoginRateLimited failed:', err instanceof Error ? err.message : err);
    throw Object.assign(new Error('Проверка безопасности входа временно недоступна'), { status: 503 });
  }
}

// Порог по учётной записи (#201): ≥ ACCOUNT_MAX_FAILED неудач за то же окно со
// всех адресов вместе — дальше вход только с адресов, откуда человек уже успешно
// входил за TRUSTED_IP_DAYS. Так распределённый подбор упирается в порог, а
// посторонний с нового адреса не может запереть владельца на его обычном месте.
// Порог выше IP-порога: опечатки одного человека с одного адреса раньше упрутся в IP.
const ACCOUNT_MAX_FAILED = 20;
const TRUSTED_IP_DAYS = 60;

/** Ключи учётной записи для счётчика: введённый логин, логин и e-mail пользователя — без регистра и пустых. */
export function accountKeys(...values: ReadonlyArray<string | null | undefined>): string[] {
  return [...new Set(values.map(value => (value ?? '').trim().toLowerCase()).filter(Boolean))];
}

/**
 * true, если подбор пароля этой учётной записи нужно остановить: неудач по её
 * ключам за окно не меньше ACCOUNT_MAX_FAILED, а с этого адреса она успешно не
 * входила. Для несуществующего логина считается так же по введённой строке —
 * ответ 429 не выдаёт, есть ли такая учётка. Ошибка БД даёт 503.
 */
export async function isAccountThrottled(keys: readonly string[], ip: string): Promise<boolean> {
  if (!keys.length) return false;
  if (!ip) throw Object.assign(new Error('Не удалось определить адрес входа'), { status: 503 });
  try {
    const r = await bypassQuery(
      `SELECT (SELECT count(*)::int FROM auth_audit
                WHERE event = 'login_failed' AND lower(login) = ANY($2::text[])
                  AND created_at >= now() - make_interval(mins => $1::int)) AS failed,
              EXISTS (SELECT 1 FROM auth_audit
                WHERE event = 'login_success' AND lower(login) = ANY($2::text[]) AND ip = $3
                  AND created_at >= now() - make_interval(days => $4::int)) AS trusted`,
      [RATE_WINDOW_MINUTES, keys, ip, TRUSTED_IP_DAYS]
    );
    const row = r.rows[0] as { failed: number; trusted: boolean } | undefined;
    return (row?.failed ?? 0) >= ACCOUNT_MAX_FAILED && row?.trusted !== true;
  } catch (err) {
    console.error('[login-guard] isAccountThrottled failed:', err instanceof Error ? err.message : err);
    throw Object.assign(new Error('Проверка безопасности входа временно недоступна'), { status: 503 });
  }
}

/**
 * IPv4 в число. Ошибка разбора — null: «почти адрес» не должен случайно совпасть.
 */
function ipv4ToInt(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out = out * 256 + n;
  }
  return out >>> 0;
}

/** IPv4-mapped IPv6 (::ffff:10.0.0.1) — тот же адрес, записанный иначе. */
function normalizeIp(ip: string): string {
  const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip.trim());
  return m?.[1] ?? ip.trim();
}

/**
 * Входит ли IP в одну запись allowlist.
 *
 * Раньше понимались только точное совпадение и /32. Подсеть вроде
 * «192.168.1.0/24» не совпадала ни с чем — а список при этом считался
 * включённым, и вход закрывался вообще для всех: администратор разрешал сеть,
 * а получал запертый аккаунт. Теперь маска IPv4 считается по битам.
 *
 * Для IPv6 оставлено точное совпадение: адреса там пишут по-разному (сжатие
 * нулей, регистр), и сравнивать их «на глаз» опаснее, чем честно не поддержать
 * подсеть до отдельного захода.
 */
function ipMatchesCidr(ip: string, cidr: string): boolean {
  const value = cidr.trim();
  if (!value) return false;
  const addrIp = normalizeIp(ip);
  if (value === ip || value === addrIp) return true;

  const slash = value.indexOf('/');
  if (slash < 0) return false;

  const addr = value.slice(0, slash).trim();
  const bitsRaw = value.slice(slash + 1).trim();
  if (!/^\d{1,3}$/.test(bitsRaw)) return false;
  const bits = Number(bitsRaw);

  const net = ipv4ToInt(addr);
  const host = ipv4ToInt(addrIp);
  if (net == null || host == null) return addr === addrIp && bits === 128;
  if (bits > 32) return false;
  if (bits === 0) return true;
  const mask = bits === 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
  return ((net & mask) >>> 0) === ((host & mask) >>> 0);
}

export { ipMatchesCidr as ipMatchesCidrForTests };

/**
 * true, если вход с данного IP разрешён для аккаунта. Семантика:
 *   нет активных записей ip_allowlist → allowlist выключен (любой IP);
 *   есть активные записи → разрешён только совпадающий IP.
 * При ошибке БД — 503: ограничения аккаунта нельзя молча отключить.
 */
export async function isIpAllowed(accountId: number, ip: string): Promise<boolean> {
  try {
    const r = await bypassQuery(
      'SELECT cidr FROM ip_allowlist WHERE account_id = $1 AND is_active',
      [accountId]
    );
    const rows = r.rows as { cidr: string }[];
    if (rows.length === 0) return true; // allowlist выключен
    if (!ip) return false; // есть ограничения, но IP неизвестен — не пускаем
    return rows.some((row) => ipMatchesCidr(ip, row.cidr));
  } catch (err) {
    console.error('[login-guard] isIpAllowed failed:', err instanceof Error ? err.message : err);
    throw Object.assign(new Error('Проверка безопасности входа временно недоступна'), { status: 503 });
  }
}
