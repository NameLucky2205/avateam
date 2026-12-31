import { pool, bypassQuery } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';

// Доступ к журналу доставок вебхуков (таблица webhook_deliveries из 0028) и к
// счётчикам надёжности на самих вебхуках (failure_count/disabled_at/last_error).
// Вся доменная логика backoff/dead/авто-отключения живёт в delivery.ts — здесь
// только persistence (тонкий слой репозитория). Все выборки скоупятся account_id.

/** Порог ПОДРЯД неуспешных доставок, после которого вебхук авто-отключается. */
export const AUTO_DISABLE_THRESHOLD = 20;
/** Сколько последних доставок отдавать в журнале по умолчанию. */
const DELIVERIES_PAGE_LIMIT = 100;

/** Статус доставки в его жизненном цикле. */
export type DeliveryStatus = 'pending' | 'success' | 'failed' | 'dead';

/** Публичное представление одной доставки (для журнала в UI). */
export interface DeliveryInfo {
  id: number;
  event: string;
  attempt: number;
  status: DeliveryStatus;
  responseStatus: number | null;
  durationMs: number | null;
  nextRetryAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Строка doставки, нужная воркеру ретраев для повторной отправки. */
export interface PendingDelivery {
  id: number;
  accountId: number;
  webhookId: number;
  event: string;
  payload: unknown;
  attempt: number;
}

interface DeliveryRow {
  id: number;
  event: string;
  attempt: number;
  status: DeliveryStatus;
  responseStatus: number | null;
  durationMs: number | null;
  nextRetryAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Результат завершённой HTTP-попытки (для записи в журнал). */
export interface AttemptResult {
  responseStatus: number | null;
  responseBody: string | null;
  durationMs: number;
}

function toIso(value: Date | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

/**
 * Создать запись о доставке в статусе pending (attempt=1). Возвращает id записи,
 * чтобы последующие updateDelivery* привязывались к ней. payload сериализуем в JSONB.
 */
export async function createDelivery(
  accId: number,
  webhookId: number,
  event: string,
  payload: unknown
): Promise<number> {
  const row = (
    await pool.query(
      `INSERT INTO webhook_deliveries (account_id, webhook_id, event, payload, attempt, status)
       VALUES ($1, $2, $3, $4::jsonb, 1, 'pending')
       RETURNING id`,
      [accId, webhookId, event, JSON.stringify(payload ?? {})]
    )
  ).rows[0] as { id: number };
  return row.id;
}

/** Зафиксировать успешную доставку: status='success' + параметры ответа. */
export async function markDeliverySuccess(deliveryId: number, result: AttemptResult): Promise<void> {
  await pool.query(
    `UPDATE webhook_deliveries
        SET status='success', response_status=$2, response_body=$3, duration_ms=$4,
            next_retry_at=NULL, updated_at=now()
      WHERE id=$1`,
    [deliveryId, result.responseStatus, result.responseBody, result.durationMs]
  );
}

/**
 * Зафиксировать неуспешную попытку. Если ретраи ещё остались (nextRetryAt задан) —
 * оставляем status='pending' с запланированным next_retry_at: именно такие записи
 * (status='pending' AND next_retry_at<=now) подхватывает claimDueDeliveries. Иначе
 * status='dead' (попытки исчерпаны). ВАЖНО: не использовать здесь 'failed' — этот
 * статус не выбирается ретрай-тиком, и доставка «зависнет» без повторов.
 */
export async function markDeliveryFailure(
  deliveryId: number,
  attempt: number,
  result: AttemptResult,
  nextRetryAt: Date | null
): Promise<void> {
  const status: DeliveryStatus = nextRetryAt ? 'pending' : 'dead';
  await pool.query(
    `UPDATE webhook_deliveries
        SET status=$2, attempt=$3, response_status=$4, response_body=$5,
            duration_ms=$6, next_retry_at=$7, updated_at=now()
      WHERE id=$1`,
    [deliveryId, status, attempt, result.responseStatus, result.responseBody, result.durationMs, nextRetryAt]
  );
}

const CLAIM_LEASE = "interval '5 minutes'";

/**
 * Атомарно зарезервировать батч просроченных доставок. SKIP LOCKED исключает
 * пересечение воркеров, lease позволяет повторить попытку после их падения.
 */
export async function claimDueDeliveries(limit: number): Promise<PendingDelivery[]> {
  // Cross-account опрос воркером (bypass): доставки ВСЕХ аккаунтов; обработка каждой
  // идёт в контексте её аккаунта (tickWebhookRetries → runWithAccount).
  const rows = (
    await bypassQuery(
      `WITH due AS (
         SELECT id FROM webhook_deliveries
          WHERE status='pending' AND next_retry_at IS NOT NULL AND next_retry_at <= now()
          ORDER BY next_retry_at, id
          LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE webhook_deliveries d
          SET next_retry_at = now() + ${CLAIM_LEASE}, updated_at=now()
         FROM due WHERE d.id = due.id
       RETURNING d.id, d.account_id AS "accountId", d.webhook_id AS "webhookId",
                 d.event, d.payload, d.attempt`,
      [limit]
    )
  ).rows as PendingDelivery[];
  return rows;
}

/**
 * Журнал последних доставок вебхука (account-scoped). Бросает 404, если вебхук
 * не найден в аккаунте (чтобы не светить чужие/несуществующие id).
 */
export async function listWebhookDeliveries(_viewer: Viewer, webhookId: number): Promise<DeliveryInfo[]> {
  const acc = await accountId();
  const owns = (
    await pool.query('SELECT 1 FROM webhooks WHERE id=$1 AND account_id=$2', [webhookId, acc])
  ).rowCount;
  if (!owns) throw Object.assign(new Error('Вебхук не найден'), { status: 404 });

  const rows = (
    await pool.query(
      `SELECT id, event, attempt, status,
              response_status AS "responseStatus", duration_ms AS "durationMs",
              next_retry_at AS "nextRetryAt", created_at AS "createdAt", updated_at AS "updatedAt"
         FROM webhook_deliveries
        WHERE webhook_id=$1 AND account_id=$2
        ORDER BY created_at DESC
        LIMIT $3`,
      [webhookId, acc, DELIVERIES_PAGE_LIMIT]
    )
  ).rows as DeliveryRow[];

  return rows.map((r) => ({
    id: r.id,
    event: r.event,
    attempt: r.attempt,
    status: r.status,
    responseStatus: r.responseStatus,
    durationMs: r.durationMs,
    nextRetryAt: toIso(r.nextRetryAt),
    createdAt: new Date(r.createdAt).toISOString(),
    updatedAt: new Date(r.updatedAt).toISOString(),
  }));
}

/** Сбросить счётчик неуспехов и авто-отключение вебхука после успешной доставки (#490). */
export async function resetWebhookFailures(webhookId: number, acc?: number): Promise<void> {
  if (acc != null) {
    await pool.query(
      `UPDATE webhooks SET failure_count = 0, disabled_at = NULL, last_error = NULL WHERE id = $1 AND account_id = $2`,
      [webhookId, acc]
    );
    return;
  }
  await pool.query(
    `UPDATE webhooks SET failure_count = 0, disabled_at = NULL, last_error = NULL WHERE id = $1`,
    [webhookId]
  );
}

/**
 * Инкремент счётчика ПОДРЯД неуспешных доставок + сохранение текста ошибки. При
 * достижении AUTO_DISABLE_THRESHOLD вебхук авто-отключается (disabled_at=now) и
 * перестаёт попадать в выборку активных (matchWebhooks). Идемпотентно по disabled_at.
 */
export async function recordWebhookFailure(webhookId: number, error: string): Promise<void> {
  await pool.query(
    `UPDATE webhooks
        SET failure_count = failure_count + 1,
            last_error = $2,
            disabled_at = CASE
              WHEN disabled_at IS NULL AND failure_count + 1 >= $3 THEN now()
              ELSE disabled_at
            END
      WHERE id = $1`,
    [webhookId, error.slice(0, 1000), AUTO_DISABLE_THRESHOLD]
  );
}
