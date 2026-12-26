import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { i18n, normalizeLocale, type Locale } from '@avateam/shared';
import { bypassQuery } from '../db.js';
import type { Role } from '../auth/sessions.js';
import type { Viewer } from '../records.js';
import { log } from '../logger.js';
import { isKeyExpired } from './key-expiry.js';
import { lowerRole } from '../auth/acting-role.js';
import { effectiveKeyTools } from './access-gate.js';
import { MCP_ROLE_SQL } from './access-role.js';

// Аутентификация внешних AI-клиентов по API-ключу (вместо серверной сессии).
// Ключ приходит в `Authorization: Bearer <key>` или `X-API-Key: <key>`.
// В БД лежит только sha256(key) — сравниваем по хешу, как с сессиями.

export interface ApiKeyAuth {
  apiKeyId: number;
  viewer: Viewer;
  accountId: number;
  allowedTools: string[];
  locale?: Locale | null;
}

/**
 * Итог проверки ключа. Просроченный ключ отличаем от неверного: человеку и
 * агенту нужно понять, что ключ не украден и не опечатан, а просто кончился
 * и его надо продлить в «MCP-доступ».
 */
export type ApiKeyCheck =
  | { ok: true; auth: ApiKeyAuth }
  | { ok: false; reason: 'missing' | 'invalid' }
  | { ok: false; reason: 'expired'; expiresAt: string };

/** Текст отказа для просроченного ключа — один на сервер и тесты. */
export const KEY_EXPIRED_MESSAGE = i18n('Срок действия ключа истёк');

/** Дочерний логгер MCP-модуля. */
const lg = log('mcp');

/** sha256 ключа в hex — то, что хранится и ищется в api_keys.token_hash. */
function keyHash(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * Достать «сырой» API-ключ из запроса: сначала `Authorization: Bearer <key>`,
 * затем `X-API-Key: <key>`. Возвращает null, если ни один заголовок не задан.
 */
export function extractApiKey(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (m && m[1]) return m[1].trim();
  }
  const header = req.headers['x-api-key'];
  const xKey = Array.isArray(header) ? header[0] : header;
  if (typeof xKey === 'string' && xKey.trim()) return xKey.trim();
  return null;
}

/**
 * Проверить API-ключ из запроса. Успех — viewer (userId/role) + accountId и
 * отметка last_used_at; иначе причина отказа (нет ключа, неверный, истёк).
 */
export async function authenticateApiKey(req: Request, now: Date = new Date()): Promise<ApiKeyCheck> {
  const raw = extractApiKey(req);
  if (!raw) return { ok: false, reason: 'missing' };

  // Ключ ищем в обход RLS: на этом маршруте аккаунт ещё неизвестен — он как раз
  // и определяется ключом. Обычный pool.query упирается в политику api_keys и
  // не находит НИЧЕГО, из-за чего MCP не пускал вообще никого. Та же причина
  // и то же решение, что у входа по паролю в auth/routes.ts.
  const row = (
    await bypassQuery(
      `SELECT k.id, k.account_id AS "accountId", k.user_id AS "userId", k.expires_at AS "expiresAt",
              k.role_limit AS "roleLimit",k.allowed_tools AS "allowedTools",
              ${MCP_ROLE_SQL} AS role, u.status, u.is_staff AS "isStaff", u.locale
         FROM api_keys k JOIN users u ON u.id = k.user_id AND u.account_id = k.account_id
        WHERE k.token_hash = $1`,
      [keyHash(raw)]
    )
  ).rows[0] as
    | { id: number; accountId: number; userId: number; expiresAt: Date | null; role: Role; status: string; isStaff: boolean;
        locale?: string | null; roleLimit?: string | null; allowedTools?: unknown }
    | undefined;

  if (!row) return { ok: false, reason: 'invalid' };
  if (row.status !== 'active') return { ok: false, reason: 'invalid' };
  if (row.role!=='owner' && row.role!=='admin' && row.role!=='member') return {ok:false,reason:'invalid'};
  if (row.roleLimit!=null && row.roleLimit!=='member' && row.roleLimit!=='admin') return {ok:false,reason:'invalid'};
  if (row.allowedTools!=null && (!Array.isArray(row.allowedTools) || row.allowedTools.some(name => typeof name!=='string'))) {
    return {ok:false,reason:'invalid'};
  }
  // Просроченный ключ не работает и не отмечается как использованный.
  if (isKeyExpired(row.expiresAt, now)) {
    lg.info({ keyId: row.id, userId: row.userId }, 'api key expired');
    return { ok: false, reason: 'expired', expiresAt: new Date(row.expiresAt!).toISOString() };
  }

  const allowedTools = await effectiveKeyTools(row.accountId, row.userId, (row.allowedTools ?? null) as string[] | null);
  if (allowedTools === null) return { ok: false, reason: 'invalid' };

  // Отметка использования — не критична для запроса, ошибки гасим тихо.
  try {
    await bypassQuery('UPDATE api_keys SET last_used_at = now() WHERE id = $1 AND account_id = $2', [row.id, row.accountId]);
  } catch (err) {
    lg.error({ err }, 'last_used_at update failed');
  }

  return {
    ok: true,
    auth: {
      apiKeyId: Number(row.id),
      // Ключ наследует признак своего владельца: выданный внешнему пользователю
      // API-ключ не должен показывать то, чего тот не видит в интерфейсе.
      viewer: { userId: row.userId, role: row.roleLimit==null ? row.role : lowerRole(row.role,row.roleLimit), isStaff: row.isStaff !== false },
      accountId: row.accountId,
      allowedTools,
      locale: normalizeLocale(row.locale),
    },
  };
}
