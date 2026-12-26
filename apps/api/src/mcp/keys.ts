import { createHash, randomBytes } from 'node:crypto';
import { pool, tx } from '../db.js';
import { accountTimezone } from '../metamodel.js';
import { auditPermissionChange } from '../permission-context.js';
import type { Viewer } from '../records.js';
import { keyExpiryState, resolveKeyExpiry, type KeyExpiryState, type KeyTtlInput } from './key-expiry.js';
import { newKeyPolicy, validateKeyTools, type KeyPolicy, type KeyRoleLimit } from './key-policy.js';
import { requireMcpTools } from './access-gate.js';

// CRUD API-ключей для MCP-доступа. Храним ТОЛЬКО sha256(token); сырой токен
// возвращается один раз при создании. Ключ привязан к пользователю (userId)
// и аккаунту — внешний AI работает под правами этого пользователя (Viewer).

const TOKEN_BYTES = 24; // 24 байта → 48 hex-символов после префикса
const TOKEN_PREFIX = 'mcp_';
const MAX_NAME_LEN = 200;

export interface ApiKeyInfo {
  id: number;
  name: string;
  lastUsedAt: string | null;
  createdAt: string;
  /** До какого момента ключ действует (решение владельца от 16.10.2026). */
  expiresAt: string;
  /** active | expiring (≤14 дней) | expired — по нему список подсвечивает строку. */
  expiryState: KeyExpiryState;
  roleLimit: KeyRoleLimit | null;
  allowedTools: string[] | null;
}

export interface CreatedApiKey {
  id: number;
  name: string;
  token: string; // plaintext — показывается ВЫЗЫВАЮЩЕМУ ОДИН раз, не хранится
  createdAt: string;
  expiresAt: string;
  roleLimit: KeyRoleLimit;
  allowedTools: string[];
}

/** Строка api_keys для списков — одна форма на все выборки. */
interface KeyRow {
  id: number; name: string; lastUsedAt: Date | null; createdAt: Date; expiresAt: Date;
  roleLimit: KeyRoleLimit | null; allowedTools: string[] | null;
}

const KEY_COLUMNS = `id, name, last_used_at AS "lastUsedAt", created_at AS "createdAt", expires_at AS "expiresAt",
  role_limit AS "roleLimit", allowed_tools AS "allowedTools"`;

function toKeyInfo(r: KeyRow, now: Date): ApiKeyInfo {
  return {
    id: r.id,
    name: r.name,
    lastUsedAt: r.lastUsedAt ? new Date(r.lastUsedAt).toISOString() : null,
    createdAt: new Date(r.createdAt).toISOString(),
    expiresAt: new Date(r.expiresAt).toISOString(),
    expiryState: keyExpiryState(r.expiresAt, now),
    roleLimit:r.roleLimit ?? null,
    allowedTools:r.allowedTools ?? null,
  };
}

async function keysOf(acc: number, userId: number): Promise<ApiKeyInfo[]> {
  const rows = (
    await pool.query(
      `SELECT ${KEY_COLUMNS} FROM api_keys WHERE account_id = $1 AND user_id = $2 ORDER BY id DESC`,
      [acc, userId]
    )
  ).rows as KeyRow[];
  const now = new Date();
  return rows.map((r) => toKeyInfo(r, now));
}

/** Номер ключа из пути: не число — 400, а не пятисотка от базы. */
export function keyIdOf(raw: unknown): number {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('Неверный номер ключа'), { status: 400 });
  return id;
}

/** sha256 токена в hex — то, что кладётся в api_keys.token_hash. */
function tokenHash(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** Сгенерировать случайный API-токен с префиксом ('mcp_' + hex). */
function generateToken(): string {
  return TOKEN_PREFIX + randomBytes(TOKEN_BYTES).toString('hex');
}

/**
 * Создать API-ключ под текущим пользователем. Генерит случайный токен, хранит
 * только его хеш, возвращает plaintext-токен ОДИН раз. Имя обязательно (непустое).
 */
// Аккаунт берём ЯВНО из сессии владельца ключа, а не из окружения.
// Роутер MCP смонтирован ДО middleware, выставляющего контекст аккаунта, поэтому
// accountId() здесь падает на запасной путь и может вернуть чужой тенант —
// именно так первые два ключа уехали в аккаунт 38 вместо рабочего первого.
//
// Срок обязателен по смыслу: не передан — 90 дней, бессрочных новых ключей нет.
export async function createApiKey(
  viewer: Viewer, name: string, acc: number, ttl: KeyTtlInput = {}, requestedPolicy: Partial<KeyPolicy> = {}
): Promise<CreatedApiKey> {
  const cleanName = name.trim().slice(0, MAX_NAME_LEN);
  if (!cleanName) throw Object.assign(new Error('Нужно имя ключа'), { status: 400 });
  const policy = newKeyPolicy(viewer.role,requestedPolicy);
  const available = await requireMcpTools(acc, viewer.userId, requestedPolicy.allowedTools);
  // Умолчание может стать уже из-за политики компании. Явное превышение
  // отклоняем полностью, чтобы сотрудник знал, что именно выдаёт.
  policy.allowedTools = policy.allowedTools.filter(name => available.has(name));
  if (!policy.allowedTools.length) throw Object.assign(new Error('Выберите хотя бы один доступный инструмент'), { status: 400 });
  const expiresAt = resolveKeyExpiry(ttl, new Date(), await accountTimezone());

  const token = generateToken();
  const row = (
    await pool.query(
      `INSERT INTO api_keys (account_id, user_id, name, token_hash, expires_at,role_limit,allowed_tools)
       VALUES ($1, $2, $3, $4, $5,$6,$7)
       RETURNING id, name, created_at AS "createdAt", expires_at AS "expiresAt"`,
      [acc, viewer.userId, cleanName, tokenHash(token), expiresAt,policy.roleLimit,policy.allowedTools]
    )
  ).rows[0] as { id: number; name: string; createdAt: Date; expiresAt: Date };

  return {
    id: row.id,
    name: row.name,
    token,
    createdAt: new Date(row.createdAt).toISOString(),
    expiresAt: new Date(row.expiresAt).toISOString(),
    ...policy,
  };
}

/**
 * Продлить ключ: новый срок отсчитывается от сегодняшнего дня. Отметка
 * «о скором конце уже сообщили» снимается — к следующему концу предупредим снова.
 * userId — чей ключ; доступ проверяет вызывающий (свой ключ или администратор).
 */
export async function extendApiKey(
  acc: number, userId: number, id: number, ttl: KeyTtlInput
): Promise<ApiKeyInfo> {
  await requireMcpTools(acc, userId);
  const expiresAt = resolveKeyExpiry(ttl, new Date(), await accountTimezone());
  const row = (
    await pool.query(
      `UPDATE api_keys SET expires_at = $4, expiry_notified_at = NULL
        WHERE id = $1 AND account_id = $2 AND user_id = $3
        RETURNING ${KEY_COLUMNS}`,
      [id, acc, userId, expiresAt]
    )
  ).rows[0] as KeyRow | undefined;
  if (!row) throw Object.assign(new Error('Ключ не найден'), { status: 404 });
  return toKeyInfo(row, new Date());
}

/**
 * Сменить список разрешённых инструментов у выданного ключа. Токен, срок и
 * роль ключа не меняются. Старый ключ с NULL («все, кроме почты») переходит на
 * явный список; обратно в NULL не переводим — NULL бывает только у старых ключей.
 * userId — чей ключ: чужой ключ не найдётся и даст 404, как у продления.
 * Аудит пишется в той же транзакции; actor берётся из runWithPermissionRole
 * вызывающего.
 */
export async function updateApiKeyTools(
  acc: number, userId: number, id: number, requested: readonly string[]
): Promise<ApiKeyInfo> {
  const allowedTools = validateKeyTools(requested);
  await requireMcpTools(acc, userId, allowedTools);
  if (!allowedTools.length) throw Object.assign(new Error('Выберите хотя бы один инструмент'), { status: 400 });
  const row = await tx(async (client) => {
    const before = (
      await client.query<{ allowedTools: string[] | null }>(
        `SELECT allowed_tools AS "allowedTools" FROM api_keys
          WHERE id = $1 AND account_id = $2 AND user_id = $3 FOR UPDATE`,
        [id, acc, userId]
      )
    ).rows[0];
    if (!before) throw Object.assign(new Error('Ключ не найден'), { status: 404 });
    const updated = (
      await client.query(
        `UPDATE api_keys SET allowed_tools = $4
          WHERE id = $1 AND account_id = $2 AND user_id = $3
          RETURNING ${KEY_COLUMNS}`,
        [id, acc, userId, allowedTools]
      )
    ).rows[0] as KeyRow;
    await auditPermissionChange('mcp_key_tools', 'api-key:' + id,
      { allowedTools: before.allowedTools }, { allowedTools }, client);
    return updated;
  });
  return toKeyInfo(row, new Date());
}

/**
 * Список ключей текущего пользователя (без токенов — их вернуть нельзя).
 * Скоупится account_id и user_id: пользователь видит только свои ключи.
 */
export async function listApiKeys(viewer: Viewer, acc: number): Promise<ApiKeyInfo[]> {
  return keysOf(acc, viewer.userId);
}

/**
 * Отозвать (удалить) ключ текущего пользователя. Скоупится account_id и user_id —
 * чужой ключ удалить нельзя. Идемпотентно: если ключа нет, бросает 404.
 */
export async function revokeApiKey(viewer: Viewer, id: number, acc: number): Promise<void> {
  const result = await pool.query(
    'DELETE FROM api_keys WHERE id = $1 AND account_id = $2 AND user_id = $3',
    [id, acc, viewer.userId]
  );
  if (!result.rowCount) throw Object.assign(new Error('Ключ не найден'), { status: 404 });
}

/**
 * Ключи произвольного пользователя — для карточки агента в администрировании.
 * Токенов не возвращает (их и нет: хранится только хеш), поэтому показывать
 * администратору чужие ключи безопасно: видно, что ключ есть и когда работал.
 */
export async function listKeysOfUser(acc: number, userId: number): Promise<ApiKeyInfo[]> {
  return keysOf(acc, userId);
}
