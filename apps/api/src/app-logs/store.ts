// Доступ к базе логов avateam_logs: запись пачек, выборка для экрана, уборка.
//
// Отдельный маленький пул на отдельную роль avateam_logs, у которой есть права
// только на таблицу app_logs. Основная база и её пулы (db.ts) здесь не
// участвуют: журнал не отнимает соединения у приложения, а приложение — у
// журнала.
//
// Модуль НЕ импортирует logger.ts: его загружает сам логгер, и любое сообщение
// отсюда через логгер вернулось бы в ту же очередь. Ошибки пула — в stderr.

import pg from 'pg';
import { rowsToJson, type LogRow } from './log-row.js';

/** Минимальный интерфейс запроса — его же подменяют тесты маршрута. */
export interface LogsDb {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: unknown[]): Promise<pg.QueryResult<R>>;
}

/** Строка журнала в ответе API. */
export interface AppLogItem {
  id: number;
  ts: string;
  level: number;
  module: string | null;
  msg: string;
  reqId: string | null;
  userId: number | null;
  accountId: number | null;
  err: { type: string | null; message: string | null; stack: string | null } | null;
  extra: Record<string, unknown>;
}

export interface AppLogsFilter {
  /** Минимальный уровень (число pino): 40 — предупреждения и серьёзнее. */
  minLevel?: number;
  module?: string;
  /** Подстрока в сообщении или тексте ошибки, без учёта регистра. */
  text?: string;
  reqId?: string;
  from?: Date;
  to?: Date;
  /** Только записи этого аккаунта. undefined — все (оператор основного аккаунта). */
  accountId?: number;
  cursor?: { ts: string; id: number };
  limit: number;
}

export interface AppLogsPage {
  items: AppLogItem[];
  nextCursor: { ts: string; id: number } | null;
}

const POOL_MAX = 3;

/** Пул базы логов. Ошибка простаивающего соединения не должна ронять процесс. */
export function createLogsPool(url: string, warn: (message: string) => void): pg.Pool {
  const pool = new pg.Pool({
    connectionString: url,
    max: POOL_MAX,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 15_000,
    application_name: 'avateam-app-logs',
  });
  pool.on('error', (err) => warn(`журнал приложения: ошибка соединения с базой логов: ${err.message}`));
  return pool;
}

const INSERT_SQL = `
  INSERT INTO app_logs (ts, level, module, msg, req_id, user_id, account_id, err_type, err_message, err_stack, extra)
  SELECT ts, level, module, msg, req_id, user_id, account_id, err_type, err_message, err_stack, COALESCE(extra, '{}'::jsonb)
    FROM jsonb_to_recordset($1::jsonb) AS r(
      ts timestamptz, level smallint, module text, msg text, req_id text, user_id bigint,
      account_id bigint, err_type text, err_message text, err_stack text, extra jsonb)`;

/** Одна пачка — один INSERT с одним параметром, сколько бы строк в ней ни было. */
export async function insertLogRows(db: LogsDb, rows: readonly LogRow[]): Promise<void> {
  if (rows.length === 0) return;
  await db.query(INSERT_SQL, [rowsToJson(rows)]);
}

/** Экранирование для LIKE: % и _ в поисковой строке — буквальные символы. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

interface Where { sql: string; params: unknown[] }

/** WHERE из фильтра; номера параметров идут подряд с $1. */
export function buildWhere(filter: Omit<AppLogsFilter, 'limit'>): Where {
  const parts: string[] = [];
  const params: unknown[] = [];
  const add = (value: unknown): string => { params.push(value); return `$${params.length}`; };

  if (filter.accountId !== undefined) parts.push(`account_id = ${add(filter.accountId)}`);
  if (filter.minLevel !== undefined) parts.push(`level >= ${add(filter.minLevel)}`);
  if (filter.module) parts.push(`module = ${add(filter.module)}`);
  if (filter.reqId) parts.push(`req_id = ${add(filter.reqId)}`);
  if (filter.from) parts.push(`ts >= ${add(filter.from.toISOString())}`);
  if (filter.to) parts.push(`ts < ${add(filter.to.toISOString())}`);
  if (filter.text) {
    const like = add(`%${escapeLike(filter.text)}%`);
    parts.push(`(msg ILIKE ${like} OR err_message ILIKE ${like})`);
  }
  if (filter.cursor) {
    const ts = add(filter.cursor.ts);
    const id = add(filter.cursor.id);
    parts.push(`(ts, id) < (${ts}::timestamptz, ${id}::bigint)`);
  }
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
}

interface DbRow {
  id: number | string;
  ts: Date | string;
  level: number;
  module: string | null;
  msg: string;
  req_id: string | null;
  user_id: number | string | null;
  account_id: number | string | null;
  err_type: string | null;
  err_message: string | null;
  err_stack: string | null;
  extra: Record<string, unknown> | null;
}

const iso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();
const numOrNull = (value: number | string | null): number | null => (value === null ? null : Number(value));

function toItem(row: DbRow): AppLogItem {
  const hasErr = row.err_type !== null || row.err_message !== null || row.err_stack !== null;
  return {
    id: Number(row.id),
    ts: iso(row.ts),
    level: row.level,
    module: row.module,
    msg: row.msg,
    reqId: row.req_id,
    userId: numOrNull(row.user_id),
    accountId: numOrNull(row.account_id),
    err: hasErr ? { type: row.err_type, message: row.err_message, stack: row.err_stack } : null,
    extra: row.extra ?? {},
  };
}

/**
 * Страница журнала, новые сверху. Курсор — (ts, id) последней строки: при
 * равном времени порядок держит id, и строки не теряются и не повторяются,
 * даже если журнал пополняется, пока человек листает.
 */
export async function queryAppLogs(db: LogsDb, filter: AppLogsFilter): Promise<AppLogsPage> {
  const { sql, params } = buildWhere(filter);
  const limitParam = `$${params.length + 1}`;
  const res = await db.query<DbRow>(
    `SELECT id, ts, level, module, msg, req_id, user_id, account_id, err_type, err_message, err_stack, extra
       FROM app_logs ${sql}
      ORDER BY ts DESC, id DESC
      LIMIT ${limitParam}`,
    [...params, filter.limit + 1],
  );
  const rows = res.rows.slice(0, filter.limit).map(toItem);
  const last = rows[rows.length - 1];
  const hasMore = res.rows.length > filter.limit;
  return { items: rows, nextCursor: hasMore && last ? { ts: last.ts, id: last.id } : null };
}

/** Модули, писавшие в журнал за последние days дней — для фильтра на экране. */
export async function listLogModules(db: LogsDb, days: number, accountId?: number): Promise<string[]> {
  const params: unknown[] = [days];
  const scope = accountId !== undefined ? `AND account_id = $${params.push(accountId)}` : '';
  const res = await db.query<{ module: string }>(
    `SELECT DISTINCT module FROM app_logs
      WHERE module IS NOT NULL AND ts >= now() - make_interval(days => $1::int) ${scope}
      ORDER BY module`,
    params,
  );
  return res.rows.map((r) => r.module);
}

const PURGE_BATCH = 10_000;
const PURGE_MAX_ROUNDS = 1_000;

/**
 * Удалить записи старше срока хранения. Порциями: одна большая транзакция на
 * сотни тысяч строк держала бы блокировки и раздувала WAL.
 */
export async function purgeOldLogs(db: LogsDb, retentionDays: number): Promise<number> {
  let total = 0;
  for (let round = 0; round < PURGE_MAX_ROUNDS; round += 1) {
    const res = await db.query(
      `DELETE FROM app_logs WHERE id IN (
         SELECT id FROM app_logs WHERE ts < now() - make_interval(days => $1::int) LIMIT $2)`,
      [retentionDays, PURGE_BATCH],
    );
    const deleted = res.rowCount ?? 0;
    total += deleted;
    if (deleted < PURGE_BATCH) break;
  }
  return total;
}
