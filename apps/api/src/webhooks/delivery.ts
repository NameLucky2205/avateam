import { createHmac } from 'node:crypto';
import { matchWebhooks, type WebhookWithSecret } from './model.js';
import {
  createDelivery,
  markDeliverySuccess,
  markDeliveryFailure,
  claimDueDeliveries,
  recordWebhookFailure,
  resetWebhookFailures,
  type AttemptResult,
  type PendingDelivery,
} from './deliveries.js';
import { runWithAccount } from '../db.js';
import { log } from '../logger.js';
import { safeOutboundFetch } from '../security/outbound-http.js';

/** Дочерний логгер доставки вебхуков. */
const lg = log('webhook');

// Доставка исходящих вебхуков. POST на url с подписанным телом. ВСЕ ошибки
// поглощаются (best-effort): сбой доставки НЕ должен ронять доменную логику,
// которая инициировала событие (outbox-воркер). Подпись — HMAC-SHA256 над
// `${timestamp}.${body}` (заголовок X-AvaTeam-Signature, без изменений).
//
// Каждое событие журналируется в webhook_deliveries (см. 0028). Неуспех планирует
// ретрай с экспоненциальным backoff; ретраи повторяет воркер через tickWebhookRetries.

const REQUEST_TIMEOUT_MS = 5_000;
/** Максимум попыток доставки (1 первичная + 4 ретрая) → дальше status='dead'. */
const MAX_ATTEMPTS = 5;
/** Линейный backoff для синхронного теста (/webhooks/:id/test), мс. */
const TEST_RETRY_DELAY_MS = 500;
const TEST_MAX_ATTEMPTS = 3;
/** Сколько тела ответа сохранять в журнал (защита от гигантских ответов). */
const MAX_RESPONSE_BODY = 2_000;
/** Размер батча ретраев за один тик воркера. */
const RETRY_BATCH_LIMIT = 50;
/** Потолок паузы backoff в минутах (1,2,4,8,16 → cap 60). */
const BACKOFF_CAP_MINUTES = 60;

interface WebhookBody {
  event: string;
  timestamp: number;
  data: unknown;
}

/**
 * Подпись тела вебхука: HMAC-SHA256(secret, `${timestamp}.${rawBody}`) в hex.
 * Получатель пересчитывает её по тому же алгоритму и сверяет с X-AvaTeam-Signature.
 * Включение timestamp в подписываемую строку защищает от replay-атак.
 */
function signBody(secret: string, timestamp: number, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Является ли HTTP-статус временным (есть смысл повторить). */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * Backoff в минутах для следующей попытки: min(60, 2^(attempt-1)) → 1,2,4,8,16,32,60.
 * attempt — номер ТОЛЬКО ЧТО завершившейся неуспешной попытки.
 */
function backoffMinutes(attempt: number): number {
  return Math.min(BACKOFF_CAP_MINUTES, 2 ** (attempt - 1));
}

/** Время следующего ретрая = now + backoff(attempt). */
function nextRetryAt(attempt: number): Date {
  return new Date(Date.now() + backoffMinutes(attempt) * 60_000);
}

/** Собрать заголовки запроса с HMAC-подписью. */
function buildHeaders(secret: string, eventType: string, timestamp: number, rawBody: string): Record<string, string> {
  const signature = signBody(secret, timestamp, rawBody);
  return {
    'Content-Type': 'application/json',
    'User-Agent': 'AvaTeam-Webhooks/1.0',
    'X-AvaTeam-Event': eventType,
    'X-AvaTeam-Timestamp': String(timestamp),
    'X-AvaTeam-Signature': `sha256=${signature}`,
  };
}

/** Исход одной HTTP-попытки: успех (2xx), временный сбой (ретраить) или фатал. */
type Outcome = 'success' | 'retryable' | 'fatal';

interface PostOutcome {
  outcome: Outcome;
  result: AttemptResult;
  error: string | null;
}

/**
 * Один POST на вебхук с таймаутом через AbortController. НИКОГДА не бросает —
 * возвращает классифицированный исход + AttemptResult (статус/тело/длительность)
 * для журнала. Сетевой сбой/таймаут трактуется как retryable.
 */
async function postWebhook(
  webhook: WebhookWithSecret,
  eventType: string,
  payload: unknown
): Promise<PostOutcome> {
  const timestamp = Date.now();
  const body: WebhookBody = { event: eventType, timestamp, data: payload };
  const rawBody = JSON.stringify(body);
  const headers = buildHeaders(webhook.secret, eventType, timestamp, rawBody);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const res = await safeOutboundFetch(webhook.url, { method: 'POST', headers, body: rawBody, signal: controller.signal });
    const durationMs = Date.now() - startedAt;
    const text = (await res.text().catch(() => '')).slice(0, MAX_RESPONSE_BODY);
    const result: AttemptResult = { responseStatus: res.status, responseBody: text, durationMs };
    if (res.status >= 200 && res.status < 300) return { outcome: 'success', result, error: null };
    const outcome: Outcome = isRetryableStatus(res.status) ? 'retryable' : 'fatal';
    return { outcome, result, error: `HTTP ${res.status}` };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const message = err instanceof Error ? err.message : String(err);
    return {
      outcome: 'retryable',
      result: { responseStatus: null, responseBody: null, durationMs },
      error: message,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Применить исход попытки к журналу и счётчикам вебхука.
 *   • success            → markDeliverySuccess + resetWebhookFailures;
 *   • retryable и попытки остались → markDeliveryFailure(failed, nextRetryAt) + recordWebhookFailure;
 *   • fatal или попытки исчерпаны  → markDeliveryFailure(dead) + recordWebhookFailure.
 * Возвращает true при успешной доставке. Всё persistence обёрнуто в try/catch выше.
 */
async function applyOutcome(
  deliveryId: number,
  webhookId: number,
  attempt: number,
  post: PostOutcome
): Promise<boolean> {
  if (post.outcome === 'success') {
    await markDeliverySuccess(deliveryId, post.result);
    await resetWebhookFailures(webhookId);
    return true;
  }

  const canRetry = post.outcome === 'retryable' && attempt < MAX_ATTEMPTS;
  const retryAt = canRetry ? nextRetryAt(attempt) : null;
  await markDeliveryFailure(deliveryId, attempt, post.result, retryAt);
  await recordWebhookFailure(webhookId, post.error ?? 'unknown error');
  if (!retryAt) {
    lg.error(`#${webhookId} ${post.error ?? 'fail'} → доставка ${attempt >= MAX_ATTEMPTS ? 'dead' : 'fatal'}`);
  }
  return false;
}

/**
 * Доставить одно событие одному вебхуку СИНХРОННО, без журналирования — для
 * ручного теста (/webhooks/:id/test). Сохранена сигнатура и HMAC-подпись.
 * До TEST_MAX_ATTEMPTS попыток на временных сбоях с линейной паузой. Не бросает.
 */
export async function deliverWebhook(
  webhook: WebhookWithSecret,
  eventType: string,
  payload: unknown
): Promise<boolean> {
  for (let attempt = 1; attempt <= TEST_MAX_ATTEMPTS; attempt += 1) {
    const post = await postWebhook(webhook, eventType, payload);
    if (post.outcome === 'success') return true;
    if (post.outcome === 'fatal' || attempt === TEST_MAX_ATTEMPTS) {
      lg.error(`#${webhook.id} ${eventType} → ${post.error} (попытка ${attempt}/${TEST_MAX_ATTEMPTS})`);
      return false;
    }
    await delay(TEST_RETRY_DELAY_MS * attempt); // 500ms, 1000ms — линейный backoff
  }
  return false;
}

/**
 * Доставить событие одному вебхуку С журналированием (первая попытка). Создаёт
 * запись webhook_deliveries (pending, attempt=1), шлёт POST, фиксирует исход и при
 * необходимости планирует ретрай. Не бросает — ошибки persistence только логируются.
 */
async function dispatchToWebhook(
  accId: number,
  webhook: WebhookWithSecret,
  eventType: string,
  payload: unknown
): Promise<void> {
  let deliveryId: number;
  try {
    deliveryId = await createDelivery(accId, webhook.id, eventType, payload);
  } catch (err) {
    lg.error({ err }, 'createDelivery failed');
    return;
  }
  const post = await postWebhook(webhook, eventType, payload);
  try {
    await applyOutcome(deliveryId, webhook.id, 1, post);
  } catch (err) {
    lg.error({ err }, 'applyOutcome failed');
  }
}

/**
 * Fan-out события всем подходящим активным вебхукам аккаунта. Параллельная
 * доставка, best-effort: ни один сбой не пробрасывается воркеру. Подбор вебхуков
 * тоже обёрнут в try/catch, чтобы ошибка БД не уронила outbox-воркер. Сигнатура
 * сохранена — worker.ts вызывает её без изменений.
 */
export async function dispatchEvent(accId: number, eventType: string, payload: unknown): Promise<void> {
  let targets: WebhookWithSecret[];
  try {
    targets = await matchWebhooks(accId, eventType);
  } catch (err) {
    lg.error({ err }, 'matchWebhooks failed');
    return;
  }
  if (!targets.length) return;
  // allSettled: одна неуспешная доставка не отменяет остальные.
  await Promise.allSettled(targets.map((w) => dispatchToWebhook(accId, w, eventType, payload)));
}

/**
 * Повторить одну запланированную доставку: подгрузить секрет/URL вебхука, послать
 * POST, зафиксировать исход с инкрементированным attempt. Если вебхук уже удалён —
 * запись «осиротела» (FK cascade обычно её снёс), просто выходим. Не бросает.
 */
async function retryDelivery(item: PendingDelivery): Promise<void> {
  // Подбор активного вебхука по account_id+id (исключая авто-отключённые) — через
  // matchWebhooks без матчинга паттернов: берём по id из уже отфильтрованного списка.
  let webhook: WebhookWithSecret | undefined;
  try {
    const active = await matchWebhooks(item.accountId, item.event);
    webhook = active.find((w) => w.id === item.webhookId);
  } catch (err) {
    lg.error({ err }, 'retry matchWebhooks failed');
    return;
  }
  const attempt = item.attempt + 1;
  if (!webhook) {
    // Вебхук отключён/удалён/больше не матчит — закрываем доставку как dead.
    try {
      await markDeliveryFailure(item.id, attempt, { responseStatus: null, responseBody: null, durationMs: 0 }, null);
    } catch (err) {
      lg.error({ err }, 'retry close-dead failed');
    }
    return;
  }

  const post = await postWebhook(webhook, item.event, item.payload);
  try {
    await applyOutcome(item.id, item.webhookId, attempt, post);
  } catch (err) {
    lg.error({ err }, 'retry applyOutcome failed');
  }
}

/**
 * Тик воркера ретраев: найти доставки status='pending' с наступившим next_retry_at
 * (батч RETRY_BATCH_LIMIT, FOR UPDATE SKIP LOCKED), повторить каждую (инкремент
 * attempt, тот же backoff/dead). НИКОГДА не бросает — оркестратор зовёт по таймеру.
 */
export async function tickWebhookRetries(): Promise<void> {
  try {
    const due = await claimDueDeliveries(RETRY_BATCH_LIMIT);
    if (!due.length) return;
    // claimDueDeliveries уже атомарно забрал запись (visibility-lease), retryDelivery шлёт
    // и фиксирует исход. Каждая доставка обрабатывается В КОНТЕКСТЕ СВОЕГО АККАУНТА
    // (multi-tenant: app-pool скоупит webhook_deliveries/webhooks по нему через RLS).
    await Promise.allSettled(
      due.map((item) => runWithAccount(item.accountId, async () => {
        await retryDelivery(item);
      }))
    );
  } catch (err) {
    lg.error({ err }, 'tickWebhookRetries failed');
  }
}
