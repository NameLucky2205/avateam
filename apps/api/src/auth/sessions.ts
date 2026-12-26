import { createHash, randomBytes } from 'node:crypto';
import { bypassQuery, type Db } from '../db.js';
import { avatarMetadata } from '../user-avatar-meta.js';
import { normalizeLocale, type AvatarDisplaySize, type Locale } from '@avateam/shared';

// Серверные сессии. Клиент получает «сырой» токен один раз (при логине), в БД
// лежит только его sha256 — поиск идёт по хешу. Срок жизни — SESSION_TTL_DAYS.

const SESSION_TTL_DAYS = Number(process.env.SESSION_TTL_DAYS || 30);
const TOKEN_BYTES = 32;

/**
 * Как часто обновляем sessions.last_seen_at. Отметка писалась на КАЖДЫЙ запрос:
 * «Обзор» — это пачка параллельных вызовов, то есть пачка UPDATE одной строки,
 * которые Postgres выстраивает в очередь на блокировке: запросы одного человека
 * шли друг за другом. На боевом к октябрю 2026 — 583 тыс. обновлений на 1 030
 * сессий. Поле — техническая метрика «когда видели» (присутствие «В сети»
 * считается по last_active_at), минутной точности ей хватает с запасом.
 */
export const LAST_SEEN_THROTTLE_MS = 60_000;

/** Пора ли обновить отметку: прошлая старше LAST_SEEN_THROTTLE_MS (или её нет). */
export function lastSeenIsStale(lastSeen: Date | string | null | undefined, now: number = Date.now()): boolean {
  if (lastSeen == null) return true;
  const at = new Date(lastSeen).getTime();
  return Number.isNaN(at) || now - at >= LAST_SEEN_THROTTLE_MS;
}

export type Role = 'owner' | 'admin' | 'member';

export interface SessionUser {
  sessionId: number;
  accountId: number;
  userId: number;
  login: string;
  name: string;
  role: Role;
  /**
   * Сотрудник компании. FALSE — внешний пользователь (клиент/контакт с личным
   * кабинетом): он не видит внутренние комментарии. См. миграцию 0066.
   */
  isStaff: boolean;
  avatarUrl?: string | null;
  avatarVersion?: number;
  avatarDisplaySize?: AvatarDisplaySize;
  permissionRoleId?: number | null;
  permissionRoleKey?: string | null;
  permissionRoleName?: string | null;
  locale?: Locale | null;
}

/** sha256 токена в hex — то, что хранится и ищется в sessions.token_hash. */
function tokenHash(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * Создать сессию. Возвращает «сырой» токен (его больше нигде не достать).
 * ip — откуда вошли: его показывают «Активные сессии» (жучок №233).
 */
export async function createSession(
  accountId: number,
  userId: number,
  userAgent?: string | null,
  ip?: string | null,
  db: Db = { query: bypassQuery },
): Promise<string> {
  const raw = randomBytes(TOKEN_BYTES).toString('base64url');
  const expires = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  await db.query(
    `INSERT INTO sessions (account_id, user_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [accountId, userId, tokenHash(raw), expires, userAgent ?? null, ip || null]
  );
  return raw;
}

/**
 * Найти живую сессию по «сырому» токену. Просроченные не возвращаются (и
 * подчищаются по ходу). Обновляет last_seen_at. null — если токена нет/истёк.
 */
export async function findSession(raw: string): Promise<SessionUser | null> {
  if (!raw) return null;
  const row = (
    await bypassQuery(
      `SELECT s.id AS session_id, s.account_id, s.user_id, s.expires_at, s.last_seen_at,
              u.login, (u.name || ' ' || u.surname) AS name, u.status, u.role, u.is_staff,
              u.avatar_hash, u.avatar_version, u.avatar_display_size,
              u.permission_role_id, pr.key AS permission_role_key, pr.name AS permission_role_name,
              u.locale
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN permission_roles pr ON pr.id = u.permission_role_id AND pr.account_id = u.account_id
        WHERE s.token_hash = $1`,
      [tokenHash(raw)]
    )
  ).rows[0] as
    | {
      session_id: number; account_id: number; user_id: number; expires_at: Date; last_seen_at: Date | null;
      login: string; name: string; status: string; role: Role; is_staff: boolean;
      avatar_hash?: string | null; avatar_version?: number; avatar_display_size?: AvatarDisplaySize;
      permission_role_id?: number | null; permission_role_key?: string | null; permission_role_name?: string | null;
      locale?: string | null;
    }
    | undefined;

  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await bypassQuery('DELETE FROM sessions WHERE id = $1', [row.session_id]);
    return null;
  }
  if (row.status !== 'active') return null;

  // Свежесть — из уже прочитанной строки, лишнего запроса нет. Предикат в UPDATE
  // прикрывает пачку одновременных запросов: опоздавшие отметку не перепишут.
  if (lastSeenIsStale(row.last_seen_at)) {
    await bypassQuery(
      `UPDATE sessions SET last_seen_at = now()
        WHERE id = $1 AND last_seen_at < now() - make_interval(secs => $2)`,
      [row.session_id, LAST_SEEN_THROTTLE_MS / 1000]
    );
  }
  return {
    sessionId: row.session_id,
    accountId: row.account_id,
    userId: row.user_id,
    login: row.login,
    name: row.name.trim(),
    role: row.role,
    isStaff: row.is_staff !== false,
    avatarUrl: avatarMetadata(row.user_id, row.avatar_hash, row.avatar_version).avatarUrl,
    avatarVersion: Number(row.avatar_version ?? 0),
    avatarDisplaySize: row.avatar_display_size ?? 'normal',
    permissionRoleId: row.permission_role_id != null ? Number(row.permission_role_id) : null,
    permissionRoleKey: row.permission_role_key ?? null,
    permissionRoleName: row.permission_role_name ?? null,
    locale: normalizeLocale(row.locale),
  };
}

/** Завершить сессию по «сырому» токену (logout). Идемпотентно. */
export async function deleteSession(raw: string): Promise<void> {
  if (!raw) return;
  await bypassQuery('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(raw)]);
}
