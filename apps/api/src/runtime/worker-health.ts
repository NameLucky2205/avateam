import type { Db } from '../db.js';
import { REDACTED, redactUrl } from '../security/log-redact.js';

/** Порог «залипшего» тика outbox-воркера (60 с без завершения тика при интервале 1 с). */
export const WORKER_STALE_THRESHOLD_MS = 60_000;

const MAX_ERROR_LENGTH = 200;

export interface WorkerHealth {
  startedAt: string | null;
  lastTickAt: string | null;
  lastTickOk: boolean | null;
  lastError: string | null;
  ticksTotal: number;
  stale: boolean;
}

export interface OutboxHealth {
  pending: number;
  failed: number;
  oldestPendingSec: number | null;
}

interface WorkerHealthState {
  startedAtMs: number | null;
  lastTickMs: number | null;
  lastTickOk: boolean | null;
  lastError: string | null;
  ticksTotal: number;
}

const INITIAL_STATE: WorkerHealthState = {
  startedAtMs: null,
  lastTickMs: null,
  lastTickOk: null,
  lastError: null,
  ticksTotal: 0,
};

let state: WorkerHealthState = { ...INITIAL_STATE };

const URL_CREDENTIALS_RE = /([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi;
const EXTRA_QUERY_SECRET_RE = /([?&](?:api[_-]?key|password|passwd|key)=)[^&#\s]*/gi;
const AUTH_SCHEME_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const KV_SECRET_RE = /\b(password|passwd|secret|token|api[_-]?key|authorization|cookie|private[_-]?key)(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi;

function extractRawError(err: unknown): string {
  if (err instanceof Error) {
    const rawCode = (err as { code?: unknown }).code;
    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    const msg = (err.message || err.name || '').trim();
    if (code && msg && !msg.includes(code)) return `${code}: ${msg}`;
    return msg || code || 'Unknown worker error';
  }
  if (typeof err === 'string') return err;
  return 'Unknown worker error';
}

/**
 * Короткий текст ошибки для /api/health/runtime без утечки секретов и стека:
 * вырезаем креды из DSN, токены в заголовках/URL/парах ключ=значение и берём
 * только первую строку с ограничением длины.
 */
export function sanitizeWorkerError(err: unknown): string {
  const firstLine = extractRawError(err).split(/\r?\n/, 1)[0] ?? '';
  const cleaned = redactUrl(firstLine)
    .replace(URL_CREDENTIALS_RE, `$1${REDACTED}@`)
    .replace(EXTRA_QUERY_SECRET_RE, `$1${REDACTED}`)
    .replace(AUTH_SCHEME_RE, `$1 ${REDACTED}`)
    .replace(KV_SECRET_RE, `$1$2${REDACTED}`)
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return 'Unknown worker error';
  if (cleaned.length <= MAX_ERROR_LENGTH) return cleaned;
  return `${cleaned.slice(0, MAX_ERROR_LENGTH - 1)}…`;
}

/** Отметить запуск воркера; при перезапуске сбрасываем прежнюю телеметрию. */
export function markWorkerStarted(now: number = Date.now()): void {
  state = {
    startedAtMs: now,
    lastTickMs: null,
    lastTickOk: null,
    lastError: null,
    ticksTotal: 0,
  };
}

/** Зафиксировать успешный проход тика outbox-диспетчера. */
export function recordTickSuccess(now: number = Date.now()): void {
  state = {
    ...state,
    lastTickMs: now,
    lastTickOk: true,
    lastError: null,
    ticksTotal: state.ticksTotal + 1,
  };
}

/** Зафиксировать сбой тика outbox-диспетчера (сообщение очищается от секретов). */
export function recordTickError(err: unknown, now: number = Date.now()): void {
  state = {
    ...state,
    lastTickMs: now,
    lastTickOk: false,
    lastError: sanitizeWorkerError(err),
    ticksTotal: state.ticksTotal + 1,
  };
}

/** Снимок состояния воркера (неблокирующий, из памяти процесса). */
export function getWorkerHealth(
  now: number = Date.now(),
  staleThresholdMs: number = WORKER_STALE_THRESHOLD_MS,
): WorkerHealth {
  const referenceMs = state.lastTickMs ?? state.startedAtMs;
  const stale = state.startedAtMs !== null
    && referenceMs !== null
    && (now - referenceMs) > staleThresholdMs;

  return {
    startedAt: state.startedAtMs !== null ? new Date(state.startedAtMs).toISOString() : null,
    lastTickAt: state.lastTickMs !== null ? new Date(state.lastTickMs).toISOString() : null,
    lastTickOk: state.lastTickOk,
    lastError: state.lastError,
    ticksTotal: state.ticksTotal,
    stale,
  };
}

/** Сброс состояния для модульных тестов. */
export function resetWorkerHealth(): void {
  state = { ...INITIAL_STATE };
}

const HEARTBEAT_INTERVAL_MS = 10_000;

/** После завершённого тика. Ошибки и восстановление публикуем сразу, без нового таймера. */
export function createHeartbeatWriter(db: Db): (snapshot: WorkerHealth) => Promise<void> {
  let publishedAt = 0;
  let lastOk: boolean | null = null;
  return async ({ startedAt, lastTickAt, lastTickOk, ticksTotal }) => {
    if (!startedAt || !lastTickAt || lastTickOk == null) return;
    const now = Date.parse(lastTickAt);
    if (lastOk === lastTickOk && now >= publishedAt && now - publishedAt < HEARTBEAT_INTERVAL_MS) return;
    await db.query(
      `INSERT INTO runtime_outbox_heartbeat (started_at, last_tick_at, last_tick_ok, ticks_total)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (singleton) DO UPDATE SET
         started_at = EXCLUDED.started_at, last_tick_at = EXCLUDED.last_tick_at,
         last_tick_ok = EXCLUDED.last_tick_ok, ticks_total = EXCLUDED.ticks_total
       WHERE runtime_outbox_heartbeat.last_tick_at <= EXCLUDED.last_tick_at`,
      [startedAt, lastTickAt, lastTickOk, ticksTotal],
    );
    publishedAt = now;
    lastOk = lastTickOk;
  };
}

/** В режиме api нет локального диспетчера. Отсутствие свежей отметки требует проверки. */
export async function readWorkerHeartbeat(db: Db, now = Date.now()): Promise<WorkerHealth> {
  const missing: WorkerHealth = {
    startedAt: null, lastTickAt: null, lastTickOk: null, lastError: null, ticksTotal: 0, stale: true,
  };
  try {
    const { rows } = await db.query<{
      started_at: Date; last_tick_at: Date; last_tick_ok: boolean; ticks_total: string | number;
    }>('SELECT started_at, last_tick_at, last_tick_ok, ticks_total FROM runtime_outbox_heartbeat WHERE singleton');
    const row = rows[0];
    if (!row) return missing;
    const age = now - row.last_tick_at.getTime();
    return {
      startedAt: row.started_at.toISOString(), lastTickAt: row.last_tick_at.toISOString(),
      lastTickOk: row.last_tick_ok, ticksTotal: Number(row.ticks_total), lastError: null,
      stale: age > WORKER_STALE_THRESHOLD_MS || age < -WORKER_STALE_THRESHOLD_MS,
    };
  } catch {
    return { ...missing, lastError: 'Не удалось прочитать состояние обработчика' };
  }
}

/**
 * Снимок очереди outbox в контексте текущего аккаунта (через RLS на domain_events).
 * Предикат `status IN ('pending', 'dead')` бьёт по индексу idx_outbox_pending и не
 * сканирует историю выполненных ('done') заданий. Best-effort: при сбое БД возвращает
 * null вместо ложных нулей (см. docs/agent/consistency.md).
 */
export async function queryOutboxHealth(db: Db): Promise<OutboxHealth | null> {
  try {
    const row = (await db.query<{
      pending: number | string;
      failed: number | string;
      oldestPendingSec: number | string | null;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE o.status = 'pending')::int AS pending,
         COUNT(*) FILTER (WHERE o.status = 'dead')::int AS failed,
         CASE
           WHEN MIN(e.occurred_at) FILTER (WHERE o.status = 'pending') IS NULL THEN NULL
           ELSE GREATEST(
             0,
             FLOOR(EXTRACT(EPOCH FROM (now() - MIN(e.occurred_at) FILTER (WHERE o.status = 'pending'))))
           )::int
         END AS "oldestPendingSec"
       FROM outbox o
       JOIN domain_events e ON e.id = o.event_id
       WHERE o.status IN ('pending', 'dead')`,
    )).rows[0];
    if (!row) return { pending: 0, failed: 0, oldestPendingSec: null };
    return {
      pending: Number(row.pending) || 0,
      failed: Number(row.failed) || 0,
      oldestPendingSec: row.oldestPendingSec == null ? null : Math.max(0, Number(row.oldestPendingSec)),
    };
  } catch {
    return null;
  }
}
