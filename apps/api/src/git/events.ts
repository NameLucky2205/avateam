// Журнал доставок вебхука Git (git_events, миграция 0240; GitLab #162).
//
// Порядок: доставку записали → GitLab получил 200 → событие обработали. Повтор
// с тем же ключом доставки (webhook-id / Idempotency-Key) в журнал второй раз не
// попадает и не обрабатывается. Упало при обработке — ошибка остаётся в журнале,
// worker повторяет (до MAX_ATTEMPTS), администратор видит и может повторить
// руками из «Настройки → Интеграции → Репозитории Git».
//
// Правило security.md: опрос — через bypass, обработка — в runWithAccount
// аккаунта события.
import { bypassQuery, pool, runWithAccount } from '../db.js';
import { accountId } from '../metamodel.js';
import { log } from '../logger.js';

const lg = log('git');

export const MAX_ATTEMPTS = 5;
/** Сколько держим захват события: дольше обработка не идёт. */
const LOCK_SECONDS = 120;
/** Повторяем не раньше, чем событие полежало: свежее обрабатывает сам приём. */
const RETRY_AFTER_SECONDS = 60;
const RETRY_BATCH = 20;
const MAX_ERROR_CHARS = 500;

export interface StoredEvent {
  id: number;
  repoId: number | null;
  eventKind: string;
  payload: Record<string, unknown>;
}

/** Обработчик события: возвращает краткий итог для журнала. */
export type GitEventHandler = (ev: StoredEvent) => Promise<unknown>;

export interface DeliveryInput {
  deliveryId: string;
  eventName: string;
  payload: Record<string, unknown>;
  repoId: number | null;
  provider?: 'gitlab';
}

/** Записать доставку. Повтор того же ключа — duplicate, без второй строки. */
export async function recordDelivery(input: DeliveryInput): Promise<{ id: number | null; duplicate: boolean }> {
  const acc = await accountId();
  const kind = typeof input.payload.object_kind === 'string' ? input.payload.object_kind.slice(0, 64) : '';
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO git_events (account_id, repo_id, provider, delivery_id, event_kind, event_name, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
     ON CONFLICT (account_id, provider, delivery_id) DO NOTHING
     RETURNING id`,
    [acc, input.repoId, input.provider ?? 'gitlab', input.deliveryId, kind, input.eventName.slice(0, 100),
      JSON.stringify(input.payload)]);
  return rows[0] ? { id: Number(rows[0].id), duplicate: false } : { id: null, duplicate: true };
}

/** Захватить событие для обработки: не применённое, не захваченное другим, с попытками в запасе. */
async function claim(id: number): Promise<StoredEvent | null> {
  const acc = await accountId();
  const { rows } = await pool.query<{ id: string; repo_id: string | null; event_kind: string; payload: Record<string, unknown> }>(
    `UPDATE git_events
        SET attempts = attempts + 1, locked_until = now() + make_interval(secs => $3)
      WHERE id = $1 AND account_id = $2 AND applied_at IS NULL AND attempts < $4
        AND (locked_until IS NULL OR locked_until <= now())
      RETURNING id, repo_id, event_kind, payload`,
    [id, acc, LOCK_SECONDS, MAX_ATTEMPTS]);
  const r = rows[0];
  return r ? { id: Number(r.id), repoId: r.repo_id == null ? null : Number(r.repo_id), eventKind: r.event_kind, payload: r.payload } : null;
}

/** Обработать событие из журнала. Ошибка не выбрасывается — она пишется в журнал. */
export async function processEvent(id: number, handler: GitEventHandler): Promise<'applied' | 'failed' | 'skipped'> {
  const ev = await claim(id);
  if (!ev) return 'skipped';
  const acc = await accountId();
  try {
    const result = await handler(ev);
    await pool.query(
      `UPDATE git_events SET applied_at = now(), locked_until = NULL, error = NULL, result = $3::jsonb
        WHERE id = $1 AND account_id = $2`,
      [id, acc, JSON.stringify(result ?? null)]);
    return 'applied';
  } catch (err) {
    lg.error({ err, eventId: id, kind: ev.eventKind }, 'событие Git не обработано');
    const message = err instanceof Error ? err.message : String(err);
    await pool.query(
      'UPDATE git_events SET locked_until = NULL, error = $3 WHERE id = $1 AND account_id = $2',
      [id, acc, message.slice(0, MAX_ERROR_CHARS)]);
    return 'failed';
  }
}

/** Повтор необработанного: опрос по всем аккаунтам, обработка — в своём. */
export async function retryPendingEvents(handler: GitEventHandler): Promise<number> {
  const { rows } = await bypassQuery<{ id: string; account_id: string }>(
    `SELECT id, account_id FROM git_events
      WHERE applied_at IS NULL AND attempts < $1
        AND (locked_until IS NULL OR locked_until < now())
        AND received_at < now() - make_interval(secs => $2)
      ORDER BY id LIMIT $3`,
    [MAX_ATTEMPTS, RETRY_AFTER_SECONDS, RETRY_BATCH]);
  let done = 0;
  // По одному и по порядку: события одного репозитория зависят друг от друга
  // (push до выкладки), параллельная обработка перепутала бы порядок.
  for (const r of rows) {
    const res = await runWithAccount(Number(r.account_id), () => processEvent(Number(r.id), handler));
    if (res === 'applied') done++;
  }
  return done;
}

export interface EventRow {
  id: number;
  repo: string | null;
  kind: string;
  name: string;
  receivedAt: string;
  appliedAt: string | null;
  attempts: number;
  error: string | null;
  result: unknown;
}

/**
 * Последние события — журнал для администратора (тело не отдаём: в нём бывают почты и имена).
 * failed — только неразобранные с ошибкой: среди последних их не видно, событий за день сотни.
 */
export async function listEvents(limit = 50, failed = false): Promise<EventRow[]> {
  const acc = await accountId();
  const { rows } = await pool.query<EventRow>(
    `SELECT e.id::int AS id, r.project_path AS repo, e.event_kind AS kind, e.event_name AS name,
            e.received_at AS "receivedAt", e.applied_at AS "appliedAt", e.attempts,
            e.error, e.result
       FROM git_events e LEFT JOIN git_repos r ON r.id = e.repo_id
      WHERE e.account_id = $1${failed ? ' AND e.applied_at IS NULL AND e.error IS NOT NULL' : ''}
      ORDER BY e.id DESC LIMIT $2`,
    [acc, Math.min(Math.max(1, Math.trunc(limit)), 200)]);
  return rows;
}

/** Повторить событие руками: снять ошибку и вернуть попытки. Применённое и сейчас обрабатываемое не трогаем (#646). */
export async function resetEvent(id: number): Promise<boolean> {
  const acc = await accountId();
  const r = await pool.query(
    `UPDATE git_events SET attempts = 0, error = NULL, locked_until = NULL
      WHERE id = $1 AND account_id = $2 AND applied_at IS NULL
        AND (locked_until IS NULL OR locked_until <= now())`, [id, acc]);
  return (r.rowCount ?? 0) > 0;
}

/** Сколько сломанных событий разбираем за один запрос: больше — не уложимся во время ответа. */
export const RETRY_FAILED_LIMIT = 50;

/**
 * Повторить сломанные события, старые первыми: «открыта» должна пройти раньше «закрыта».
 * Повтор одного не мешает остальным. left — сколько событий осталось с ошибкой, вместе с упавшими снова.
 */
export async function retryFailedEvents(
  handler: GitEventHandler, limit = RETRY_FAILED_LIMIT,
): Promise<{ applied: number; failed: number; left: number }> {
  const acc = await accountId();
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM git_events
      WHERE account_id = $1 AND applied_at IS NULL AND error IS NOT NULL
        AND (locked_until IS NULL OR locked_until <= now())
      ORDER BY attempts DESC, id LIMIT $2`, [acc, limit]);
  let applied = 0;
  let failed = 0;
  // attempts DESC: упавшие снова уходят в конец и не загораживают остальные.
  // По одному: события одной задачи зависят друг от друга.
  for (const id of rows.map((r) => Number(r.id)).sort((a, b) => a - b)) {
    if (!(await resetEvent(id))) continue;
    const result = await processEvent(id, handler);
    if (result === 'applied') applied++;
    else if (result === 'failed') failed++;
  }
  const rest = await pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM git_events WHERE account_id = $1 AND applied_at IS NULL AND error IS NOT NULL', [acc]);
  return { applied, failed, left: rest.rows[0]?.n ?? 0 };
}
