// Защита от повтора мутирующих MCP-вызовов (GitLab #457).
//
// Повтор сетевого запроса с тем же idempotencyKey и теми же аргументами возвращает
// исходный ответ без повторного выполнения обработчика (дубликат не создаётся).
// Тот же ключ с другими аргументами → 409 idempotency_conflict.
import { createHash } from 'node:crypto';
import { pool, type Db } from '../db.js';
import { log } from '../logger.js';
import { InvalidToolArgs, type JsonSchema } from './args.js';
import { t } from '@avateam/shared';

const lg = log('mcp-idempotency');

export const IDEMPOTENCY_KEY_MAX = 200;
export const IDEMPOTENCY_TTL_HOURS = 24;

export const IDEMPOTENCY_KEY_SCHEMA = {
  type: 'string',
  minLength: 1,
  maxLength: IDEMPOTENCY_KEY_MAX,
  description: 'Ключ повтора (TTL 24ч): повторный запрос с тем же ключом и аргументами вернёт прежний ответ без создания дубля',
} as const;

/**
 * Возвращает копию inputSchema с полем idempotencyKey для мутирующих инструментов
 * (без мутации исходной схемы). Читающие инструменты возвращаются без изменений.
 */
export function withIdempotencySchema(schema: JsonSchema, readOnly: boolean): JsonSchema {
  if (readOnly) return schema;
  const rawProps = schema.properties;
  if (!rawProps || typeof rawProps !== 'object' || Array.isArray(rawProps)) return schema;
  const props = rawProps as Record<string, unknown>;
  if ('idempotencyKey' in props) return schema;
  return {
    ...schema,
    properties: {
      ...props,
      idempotencyKey: IDEMPOTENCY_KEY_SCHEMA,
    },
  };
}

/** Инструменты, у которых dry_run по умолчанию true (опущенный dry_run тоже не пишет в БД). */
export const DEFAULT_DRY_RUN_TOOLS: ReadonlySet<string> = new Set([
  'mail_update_messages',
  'mail_apply_rule',
  'bulk_set_estimate',
  'close_sprint',
]);

/** Поддерживает ли схема инструмента параметр dry_run. */
export function toolSupportsDryRun(schema: JsonSchema): boolean {
  const props = schema.properties;
  return Boolean(props && typeof props === 'object' && !Array.isArray(props) && 'dry_run' in props);
}

/**
 * Является ли вызов пробным прогоном с учётом того, поддерживает ли инструмент dry_run
 * и какое значение у него по умолчанию. Проверяет строго snake_case `dry_run`, как все обработчики.
 */
export function isEffectiveDryRun(toolName: string, cleanArgs: unknown, supportsDryRun: boolean): boolean {
  if (!supportsDryRun) return false;
  const obj = cleanArgs && typeof cleanArgs === 'object' && !Array.isArray(cleanArgs)
    ? (cleanArgs as Record<string, unknown>)
    : null;
  if (DEFAULT_DRY_RUN_TOOLS.has(toolName)) {
    return obj?.dry_run !== false;
  }
  return obj?.dry_run === true;
}

/** Стабильная сериализация JSON с сортировкой ключей объектов на всех уровнях. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** SHA-256 от канонического представления аргументов инструмента. */
export function canonicalRequestHash(args: unknown): string {
  return createHash('sha256').update(canonicalJson(args ?? {})).digest('hex');
}

function validateKey(raw: unknown, source: string): string {
  if (typeof raw !== 'string') {
    throw new InvalidToolArgs(t('Поле "{v0}" должно быть непустой строкой', { v0: source }), {
      code: 'invalid_args',
      missing: [source],
      hint: t('Передайте уникальную строку длиной 1–{v0} символов в "{v1}".', { v0: IDEMPOTENCY_KEY_MAX, v1: source }),
    });
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > IDEMPOTENCY_KEY_MAX) {
    throw new InvalidToolArgs(t('Поле "{v0}" должно содержать от 1 до {v1} символов', { v0: source, v1: IDEMPOTENCY_KEY_MAX }), {
      code: 'invalid_args',
      hint: t('Используйте короткий уникальный идентификатор (например UUID) в "{v0}".', { v0: source }),
    });
  }
  return trimmed;
}

/**
 * Извлечь idempotencyKey из arguments (idempotencyKey / idempotency_key) или HTTP-заголовка.
 * Возвращает очищенную копию arguments без служебного поля (не мутируя вход).
 */
export function extractIdempotencyKey(
  args: unknown,
  headerKey?: string | null,
): { key: string | null; cleanArgs: unknown } {
  const isPlainObj = Boolean(args) && typeof args === 'object' && !Array.isArray(args);
  if (!isPlainObj) {
    const k = headerKey != null && headerKey !== '' ? validateKey(headerKey, 'Idempotency-Key') : null;
    return { key: k, cleanArgs: args };
  }
  const obj = args as Record<string, unknown>;
  const hasCamel = 'idempotencyKey' in obj && obj.idempotencyKey !== undefined && obj.idempotencyKey !== null;
  const hasSnake = 'idempotency_key' in obj && obj.idempotency_key !== undefined && obj.idempotency_key !== null;
  let key: string | null = null;
  if (hasCamel) key = validateKey(obj.idempotencyKey, 'idempotencyKey');
  else if (hasSnake) key = validateKey(obj.idempotency_key, 'idempotency_key');
  else if (headerKey != null && headerKey !== '') key = validateKey(headerKey, 'Idempotency-Key');

  if (!('idempotencyKey' in obj) && !('idempotency_key' in obj)) {
    return { key, cleanArgs: args };
  }
  const { idempotencyKey: _a, idempotency_key: _b, ...rest } = obj;
  return { key, cleanArgs: rest };
}

export interface IdempotentRunOptions<T> {
  acc: number;
  userId: number;
  toolName: string;
  accessScope?: string;
  key: string | null;
  cleanArgs: unknown;
  isDryRun: boolean;
  readOnly: boolean;
  db?: Db;
  execute: () => Promise<T>;
}

/**
 * Выполнить обработчик инструмента с защитой от повтора по idempotencyKey.
 * Без ключа, для readOnly-инструментов или при dry_run=true — таблица БД не трогается.
 */
export async function runWithIdempotency<T>(opts: IdempotentRunOptions<T>): Promise<{ output: T; replayed: boolean }> {
  if (!opts.key || opts.isDryRun || opts.readOnly) {
    return { output: await opts.execute(), replayed: false };
  }
  const db = opts.db ?? pool;
  // Два ключа одного человека могут иметь разный доступ. Совпадение строки
  // повтора между ними не должно возвращать сохранённый ответ другого агента.
  const hash = canonicalRequestHash(opts.accessScope
    ? { scope: opts.accessScope, args: opts.cleanArgs }
    : opts.cleanArgs);

  // Протухший ключ освобождается перед вставкой.
  await db.query(
    `DELETE FROM mcp_idempotency_keys
      WHERE account_id = $1 AND user_id = $2 AND tool_name = $3 AND idempotency_key = $4
        AND expires_at <= now()`,
    [opts.acc, opts.userId, opts.toolName, opts.key],
  );

  const inserted = await db.query<{ status: string }>(
    `INSERT INTO mcp_idempotency_keys
       (account_id, user_id, tool_name, idempotency_key, request_hash, status, expires_at)
     VALUES ($1, $2, $3, $4, $5, 'pending', now() + ($6 || ' hours')::interval)
     ON CONFLICT (account_id, user_id, tool_name, idempotency_key) DO NOTHING
     RETURNING status`,
    [opts.acc, opts.userId, opts.toolName, opts.key, hash, String(IDEMPOTENCY_TTL_HOURS)],
  );

  if ((inserted.rowCount ?? 0) === 0) {
    const existing = (await db.query<{
      requestHash: string;
      status: 'pending' | 'completed';
      responseJson: T;
    }>(
      `SELECT request_hash AS "requestHash", status, response_json AS "responseJson"
         FROM mcp_idempotency_keys
        WHERE account_id = $1 AND user_id = $2 AND tool_name = $3 AND idempotency_key = $4`,
      [opts.acc, opts.userId, opts.toolName, opts.key],
    )).rows[0];

    if (!existing) {
      throw Object.assign(new Error('Ключ повтора устарел во время обработки — повторите запрос'), {
        status: 409,
        code: 'idempotency_in_progress',
      });
    }
    if (existing.requestHash !== hash) {
      throw Object.assign(
        new Error('Ключ повтора уже использован с другими аргументами'),
        { status: 409, code: 'idempotency_conflict' },
      );
    }
    if (existing.status === 'pending') {
      throw Object.assign(
        new Error('Запрос с этим ключом повтора ещё выполняется'),
        { status: 409, code: 'idempotency_in_progress' },
      );
    }
    return { output: existing.responseJson, replayed: true };
  }

  let output: T;
  try {
    output = await opts.execute();
  } catch (err) {
    // Проваленный вызов не должен «намертво» занимать ключ повтора.
    try {
      await db.query(
        `DELETE FROM mcp_idempotency_keys
          WHERE account_id = $1 AND user_id = $2 AND tool_name = $3 AND idempotency_key = $4
            AND status = 'pending'`,
        [opts.acc, opts.userId, opts.toolName, opts.key],
      );
    } catch { /* ignore cleanup failure */ }
    throw err;
  }

  // Мутация уже зафиксирована: если запись кэша сорвётся, блокировку НЕ удаляем
  // и возвращаем результат, чтобы ретрай клиента не продублировал операцию.
  try {
    await db.query(
      `UPDATE mcp_idempotency_keys
          SET status = 'completed', response_json = $5::jsonb
        WHERE account_id = $1 AND user_id = $2 AND tool_name = $3 AND idempotency_key = $4`,
      [opts.acc, opts.userId, opts.toolName, opts.key, JSON.stringify(output ?? null)],
    );
  } catch (persistErr) {
    lg.error({ err: persistErr, toolName: opts.toolName, acc: opts.acc }, 'failed to persist idempotency response');
  }
  return { output, replayed: false };
}

/**
 * Фоновая очистка протухших ключей повтора порциями (для worker / keyExpiryTick).
 * Принимает системный query-исполнитель (например bypassQuery из allowlist-модуля).
 */
export async function purgeExpiredIdempotencyKeys(
  queryFn: Db['query'],
  batchLimit = 1000,
  maxBatches = 5,
): Promise<number> {
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const res = await queryFn(
      `DELETE FROM mcp_idempotency_keys
        WHERE ctid IN (
          SELECT ctid FROM mcp_idempotency_keys
           WHERE expires_at <= now()
           LIMIT $1
        )`,
      [batchLimit],
    );
    const deleted = res.rowCount ?? 0;
    total += deleted;
    if (deleted < batchLimit) break;
  }
  return total;
}
