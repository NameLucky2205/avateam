// Запись разговора: скачивание из АТС в закрытое хранилище и выдача по правам (GitLab #289).
//
// Было: послушать разговор можно только в кабинете Ростелекома, пока запись там
// не удалена по сроку хранения.
//
// Стало: после конца звонка сервер сам забирает файл. Ссылка из get_record
// временная и одноразовая, поэтому в базе её нет — только файл в хранилище и
// состояние: ждёт, получена, не удалось. Состояние повторено в payload.call
// действия под тем же замком сессии, что и остальные сведения о звонке, — так
// его без лишних соединений видят очередь ответов и лента.

import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { primaryAccountId } from '../primary-account.js';
import { putFile, type StoredFile } from '../files/storage.js';
import { dropUnreferenced } from '../files/gc.js';
import { readScopeOf } from '../dev/project-access.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { log } from '../logger.js';
import { createRostelecomApiClient, downloadRostelecomRecording, type RecordingDownload,
  type RostelecomApiConfig } from './rostelecom-client.js';
import { MAX_RECORDING_BYTES, afterFailedAttempt, audioTypeOf, type RecordingState, type RecordingStatus } from './call-recording-rules.js';
import { rostelecomConfig } from './rostelecom.js';

const lg = log('call-recordings');
const LOCK_NAMESPACE = 0x70686f6e;
/** На время попытки строка «занята»: параллельный прогон её не возьмёт. */
const LEASE_MS = 10 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
/** Записи старше этого срока в АТС, скорее всего, уже удалены — не тратим на них квоту запросов. */
const DISCOVER_DAYS = 14;
const BATCH = 5;
export const DEFAULT_CALL_RECORDING_RETENTION_DAYS = 180;
const MIN_CALL_RECORDING_RETENTION_DAYS = 1;
const MAX_CALL_RECORDING_RETENTION_DAYS = 3650;

/**
 * Срок хранения записей разговоров в днях (152-ФЗ, GitLab #299).
 * Читается из CALL_RECORDING_RETENTION_DAYS, по умолчанию 180, ограничен [1, 3650].
 */
export function callRecordingRetentionDays(raw: string | undefined = process.env.CALL_RECORDING_RETENTION_DAYS): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_CALL_RECORDING_RETENTION_DAYS;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return DEFAULT_CALL_RECORDING_RETENTION_DAYS;
  return Math.min(MAX_CALL_RECORDING_RETENTION_DAYS, Math.max(MIN_CALL_RECORDING_RETENTION_DAYS, Math.trunc(n)));
}

interface Claimed { id: number; actionId: number; domain: string; sessionId: string; attempts: number }
export interface RecordingDependencies {
  config(): RostelecomApiConfig | null;
  accountId(): Promise<number>;
  primaryAccountId(): Promise<number>;
  db: Db;
  transaction<T>(fn: (client: Db) => Promise<T>): Promise<T>;
  createClient(config: RostelecomApiConfig): Pick<ReturnType<typeof createRostelecomApiClient>, 'getRecord'>;
  download: RecordingDownload;
  store(content: Buffer): Promise<StoredFile>;
  /** Убрать файл, который успели сохранить, но строка уже не ждёт его. */
  discard(storageKey: string): Promise<unknown>;
  retentionDays?(): number;
  now(): Date;
}

const CALL_ACTION = `a.type='call' AND a.channel='phone' AND NOT a.is_deleted AND r.deleted_at IS NULL`;
const lockSession = (client: Db, acc: number, domain: string, sessionId: string) =>
  client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [LOCK_NAMESPACE, `${acc}:rostelecom:${domain}:${sessionId}`]);
const mirror = (client: Db, acc: number, actionId: number, status: RecordingStatus) => client.query(
  `UPDATE record_actions a SET payload=jsonb_set(COALESCE(a.payload,'{}'::jsonb),'{call,recording}',$3::jsonb,true)
   FROM records r WHERE a.id=$2 AND r.id=a.record_id AND r.account_id=$1 AND a.payload ? 'call'`,
  [acc, actionId, JSON.stringify({ status })]);
const mirrorExpired = (client: Db, acc: number, actionId: number) => client.query(
  `UPDATE record_actions a
      SET payload = jsonb_set(
            jsonb_set(COALESCE(a.payload, '{}'::jsonb), '{call,recording}', '{"status":"expired"}'::jsonb, true),
            '{call,recordingAvailable}', 'false'::jsonb, true
          )
     FROM records r
    WHERE a.id=$2 AND r.id=a.record_id AND r.account_id=$1
      AND a.payload ? 'call' AND jsonb_typeof(a.payload->'call') = 'object'`,
  [acc, actionId]);

export function createCallRecordings(deps: RecordingDependencies) {
  async function context(): Promise<{ acc: number; config: RostelecomApiConfig } | null> {
    const config = deps.config(); if (!config) return null;
    const acc = await deps.accountId();
    return acc === await deps.primaryAccountId() ? { acc, config } : null;
  }

  /** Одна попытка: ссылка → файл → хранилище. Любой сбой — отложенный повтор, а не потеря записи. */
  async function attempt(acc: number, config: RostelecomApiConfig, row: Claimed): Promise<RecordingState> {
    let file: StoredFile | null = null; let mime: string | null = null; let failure = '';
    try {
      const url = await deps.createClient(config).getRecord(row.sessionId);
      const content = await deps.download(url, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS));
      if (content.length > MAX_RECORDING_BYTES) throw new Error('Запись больше допустимого размера');
      mime = audioTypeOf(content);
      if (!mime) throw new Error('АТС вернула не аудиофайл');
      file = await deps.store(content);
    } catch (error) {
      // Текст ошибки провайдера в базу не кладём целиком: в нём может оказаться ссылка с одноразовым ключом.
      failure = (error instanceof Error ? error.message : 'Неизвестная ошибка').replace(/https?:\/\/\S+/gi, '[ссылка]').slice(0, 300);
    }
    let orphan: string | null = null;
    const status = await deps.transaction(async (client): Promise<RecordingState> => {
      await lockSession(client, acc, row.domain, row.sessionId);
      const current = (await client.query<{
        status: RecordingStatus;
        expiresAt?: string | Date | null;
        createdAt?: string | Date | null;
      }>(
        `SELECT status, expires_at AS "expiresAt", created_at AS "createdAt"
           FROM phone_call_recordings
          WHERE id=$1 AND account_id=$2
          FOR UPDATE`,
        [row.id, acc],
      )).rows[0];
      if (!current || current.status !== 'pending') { orphan = file?.storageKey ?? null; return current?.status ?? 'failed'; }
      const now = deps.now();
      const retentionDays = (deps.retentionDays ?? callRecordingRetentionDays)();
      const expiresMs = current.expiresAt != null ? Date.parse(String(current.expiresAt)) : Number.NaN;
      const createdMs = current.createdAt != null ? Date.parse(String(current.createdAt)) : Number.NaN;
      const effectiveExpiresMs = Number.isFinite(expiresMs)
        ? expiresMs
        : (Number.isFinite(createdMs) ? createdMs + retentionDays * 86_400_000 : Number.NaN);
      if (Number.isFinite(effectiveExpiresMs) && effectiveExpiresMs <= now.getTime()) {
        orphan = file?.storageKey ?? null;
        await client.query(`DELETE FROM phone_call_recordings WHERE id=$1 AND account_id=$2`, [row.id, acc]);
        await mirrorExpired(client, acc, row.actionId);
        return 'expired';
      }
      if (file) {
        // Сохраняем исходный expires_at (привязанный к созданию звонка), а не продлеваем его от now() (#718).
        await client.query(
          `UPDATE phone_call_recordings SET status='stored',attempts=attempts+1,next_attempt_at=NULL,last_error=NULL,
             storage_key=$3,sha256=$4,size_bytes=$5,mime_type=$6,stored_at=$7,
             expires_at=COALESCE(expires_at, created_at + make_interval(days => $8)) WHERE id=$1 AND account_id=$2`,
          [row.id, acc, file.storageKey, file.sha256, file.size, mime, now.toISOString(), retentionDays]);
        await mirror(client, acc, row.actionId, 'stored');
        return 'stored';
      }
      const next = afterFailedAttempt(row.attempts, now);
      await client.query(
        `UPDATE phone_call_recordings SET status=$3,attempts=$4,next_attempt_at=$5,last_error=$6 WHERE id=$1 AND account_id=$2`,
        [row.id, acc, next.status, next.attempts, next.nextAttemptAt, failure]);
      if (next.status === 'failed') await mirror(client, acc, row.actionId, 'failed');
      lg.warn({ recordingId: row.id, attempts: next.attempts, final: next.status === 'failed' }, 'запись разговора не получена');
      return next.status;
    });
    if (orphan) await deps.discard(orphan);
    return status;
  }

  /** Поставить запись звонка в очередь. Повторная доставка call_events вторую строку не создаёт. */
  async function enqueue(acc: number, domain: string, sessionId: string): Promise<boolean> {
    return deps.transaction(async (client) => {
      await lockSession(client, acc, domain, sessionId);
      const action = (await client.query<{
        id: number;
        recording: boolean;
        recordingStatus?: string | null;
        createdAt?: string | Date | null;
      }>(
        `SELECT a.id,
                COALESCE((a.payload->'call'->>'recordingAvailable')::boolean,false) AS recording,
                a.payload->'call'->'recording'->>'status' AS "recordingStatus",
                a.created_at AS "createdAt"
         FROM record_actions a JOIN records r ON r.id=a.record_id
         WHERE r.account_id=$1 AND a.external_id=$2 AND ${CALL_ACTION} ORDER BY a.id LIMIT 1`,
        [acc, `rostelecom:${domain}:${sessionId}`])).rows[0];
      if (!action?.recording || action.recordingStatus === 'expired') return false;
      const retentionDays = (deps.retentionDays ?? callRecordingRetentionDays)();
      const now = deps.now();
      const createdMs = action.createdAt != null ? Date.parse(String(action.createdAt)) : Number.NaN;
      const anchorMs = Number.isFinite(createdMs) ? createdMs : now.getTime();
      if (anchorMs <= now.getTime() - retentionDays * 86_400_000) {
        return false;
      }
      const expiresAt = new Date(anchorMs + retentionDays * 86_400_000).toISOString();
      const inserted = (await client.query<{ id: number }>(
        `INSERT INTO phone_call_recordings(account_id,action_id,domain,session_id,next_attempt_at,expires_at)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (account_id,domain,session_id) DO NOTHING RETURNING id`,
        [acc, action.id, domain, sessionId, now.toISOString(), expiresAt])).rows[0];
      if (!inserted) return false;
      await mirror(client, acc, Number(action.id), 'pending');
      return true;
    });
  }

  /**
   * После конца звонка: в очередь и сразу прогон. Само скачивание идёт только
   * через прогон — по одному файлу: двадцать звонков, закончившихся разом, не
   * должны держать в памяти двадцать записей.
   */
  async function schedule(domain: string, sessionId: string): Promise<boolean> {
    const ctx = await context();
    if (!ctx || domain !== ctx.config.domain || !sessionId || sessionId.length > 256) return false;
    const queued = await enqueue(ctx.acc, domain, sessionId);
    if (queued) await processDue();
    return queued;
  }

  let running: Promise<number> | null = null;
  /** Один прогон за раз; пришедший во время прогона дожидается его и запускает свой — его строка могла не попасть в выборку. */
  async function processDue(): Promise<number> {
    while (running) await running.catch(() => 0);
    running = drain();
    try { return await running; } finally { running = null; }
  }

  /** Добрать звонки с записью без строки и выполнить попытки, срок которых настал. */
  async function drain(): Promise<number> {
    const ctx = await context(); if (!ctx) return 0;
    const { acc, config } = ctx;
    const now = deps.now();
    const retentionDays = (deps.retentionDays ?? callRecordingRetentionDays)();
    // Не ищем звонки старше срока хранения (#718): при CALL_RECORDING_RETENTION_DAYS < DISCOVER_DAYS
    // удалённые по сроку записи иначе повторно скачивались бы из АТС.
    const discoverDays = Math.min(DISCOVER_DAYS, retentionDays);
    const missing = (await deps.db.query<{ sessionId: string }>(
      `SELECT a.payload->'call'->>'sessionId' AS "sessionId" FROM record_actions a JOIN records r ON r.id=a.record_id
       WHERE r.account_id=$1 AND ${CALL_ACTION} AND a.external_id LIKE $2
         AND (a.payload->'call'->>'recordingAvailable')::boolean IS TRUE
         AND COALESCE(a.payload->'call'->'recording'->>'status', '') <> 'expired'
         AND a.created_at > $3
         AND NOT EXISTS (SELECT 1 FROM phone_call_recordings p WHERE p.action_id=a.id)
       ORDER BY a.id DESC LIMIT $4`,
      [acc, `rostelecom:${config.domain.replace(/[\\%_]/g, '\\$&')}:%`, new Date(now.getTime() - discoverDays * 86_400_000).toISOString(), BATCH])).rows;
    let done = 0;
    for (const row of missing) if (row.sessionId) await enqueue(acc, config.domain, row.sessionId);
    const due = (await deps.db.query<Claimed>(
      `UPDATE phone_call_recordings p SET next_attempt_at=$3
       WHERE p.id IN (SELECT id FROM phone_call_recordings WHERE account_id=$1 AND domain=$5 AND status='pending'
                      AND next_attempt_at <= $2
                      AND (expires_at IS NULL OR expires_at > $2)
                      ORDER BY next_attempt_at LIMIT $4 FOR UPDATE SKIP LOCKED)
       RETURNING p.id, p.action_id AS "actionId", p.domain, p.session_id AS "sessionId", p.attempts`,
      [acc, now.toISOString(), new Date(now.getTime() + LEASE_MS).toISOString(), BATCH, config.domain])).rows;
    for (const row of due) { await attempt(acc, config, { ...row, id: Number(row.id), actionId: Number(row.actionId), attempts: Number(row.attempts) }); done += 1; }
    return done;
  }
  /**
   * Ручной повтор для записи в состоянии «не удалось получить».
   *
   * Было: после шести неудачных попыток запись оставалась недоступной навсегда,
   * даже если в АТС она появилась позже. Стало: сотрудник нажимает «Попробовать
   * ещё раз» — счётчик попыток обнуляется, запись возвращается в очередь.
   * Само скачивание здесь не запускается — только постановка в очередь.
   * false — повторять нечего: строки нет или она не в состоянии «не удалось».
   */
  async function retry(actionId: number): Promise<boolean> {
    const ctx = await context(); if (!ctx) return false;
    const { acc } = ctx;
    const nowIso = deps.now().toISOString();
    const found = (await deps.db.query<{ id: number; domain: string; sessionId: string }>(
      `SELECT id, domain, session_id AS "sessionId" FROM phone_call_recordings
       WHERE account_id=$1 AND action_id=$2 AND status='failed'
         AND (expires_at IS NULL OR expires_at > $3)`, [acc, actionId, nowIso])).rows[0];
    if (!found) return false;
    const queued = await deps.transaction(async (client) => {
      await lockSession(client, acc, found.domain, found.sessionId);
      const updated = (await client.query(
        `UPDATE phone_call_recordings SET status='pending', attempts=0, next_attempt_at=$3, last_error=NULL
         WHERE id=$1 AND account_id=$2 AND status='failed'
           AND (expires_at IS NULL OR expires_at > $3) RETURNING id`,
        [found.id, acc, nowIso])).rows.length > 0;
      if (updated) await mirror(client, acc, actionId, 'pending');
      return updated;
    });
    // Скачивание не ждём: оно идёт до двух минут, а человеку нужен ответ сразу.
    // Запись подхватит прогон, который запускает вызывающий, или фоновый — раз в минуту.
    return queued;
  }
  return { schedule, processDue, retry };
}

const recordings = createCallRecordings({ config: () => rostelecomConfig(), accountId, primaryAccountId, db: pool,
  transaction: (fn) => tx(fn), createClient: createRostelecomApiClient, download: downloadRostelecomRecording,
  store: putFile, discard: (key) => dropUnreferenced([key]), now: () => new Date() });
export const scheduleCallRecording = recordings.schedule;
export const processDueCallRecordings = recordings.processDue;
export const retryCallRecording = recordings.retry;

/**
 * Удалить записи разговоров с истёкшим сроком хранения (152-ФЗ, GitLab #299, #498, #718),
 * пометить их в record_actions как expired (и снять recordingAvailable, чтобы лента не
 * показывала устаревший 'stored', а фоновый drain не скачивал запись повторно из АТС)
 * и убрать с диска файлы, на которые больше не ссылается ни одна таблица.
 *
 * По умолчанию работает в текущем контексте аккаунта через pool (RLS).
 * Для cross-account зачистки воркер передаёт bypass-клиент явно.
 */
export async function purgeExpiredCallRecordings(
  limit = 100,
  deps: { db?: Db; drop?: (keys: readonly string[]) => Promise<number>; retentionDays?: () => number } = {},
): Promise<{ deleted: number; filesRemoved: number }> {
  const batchLimit = Math.min(1000, Math.max(1, Math.trunc(limit)));
  const db = deps.db ?? pool;
  const drop = deps.drop ?? dropUnreferenced;
  const retentionDays = (deps.retentionDays ?? callRecordingRetentionDays)();
  const { rows } = await db.query<{ id: number; storageKey: string | null }>(
    `WITH expired AS (
       SELECT p.id, p.account_id, p.action_id
         FROM phone_call_recordings p
         LEFT JOIN record_actions a ON a.id = p.action_id
        WHERE (p.expires_at IS NOT NULL AND p.expires_at <= now())
           OR (p.expires_at IS NULL AND COALESCE(a.created_at, p.created_at) <= now() - make_interval(days => $2))
        ORDER BY COALESCE(p.expires_at, a.created_at, p.created_at) ASC, p.id ASC
        LIMIT $1
        FOR UPDATE OF p SKIP LOCKED
     ),
     deleted AS (
       DELETE FROM phone_call_recordings p
        USING expired e
        WHERE p.id = e.id AND p.account_id = e.account_id
       RETURNING p.id, p.account_id, p.action_id, p.storage_key
     ),
     mirrored AS (
       UPDATE record_actions a
          SET payload = jsonb_set(
                jsonb_set(COALESCE(a.payload, '{}'::jsonb), '{call,recording}', '{"status":"expired"}'::jsonb, true),
                '{call,recordingAvailable}', 'false'::jsonb, true
              )
         FROM deleted d, records r
        WHERE a.id = d.action_id
          AND r.id = a.record_id
          AND r.account_id = d.account_id
          AND a.payload ? 'call'
          AND jsonb_typeof(a.payload->'call') = 'object'
       RETURNING a.id
     )
     SELECT d.id, d.storage_key AS "storageKey"
       FROM deleted d`,
    [batchLimit, retentionDays],
  );
  if (rows.length === 0) return { deleted: 0, filesRemoved: 0 };
  const keys = rows
    .map((r) => r.storageKey)
    .filter((k): k is string => typeof k === 'string' && k.length > 0);
  const filesRemoved = keys.length > 0 ? await drop(keys) : 0;
  lg.info({ deleted: rows.length, filesRemoved }, 'просроченные записи разговоров удалены');
  return { deleted: rows.length, filesRemoved };
}

export type RecordingAccess =
  | { kind: 'missing' } | { kind: 'forbidden' } | { kind: 'unavailable'; status: 'none' | 'pending' | 'failed' | 'expired' }
  | { kind: 'file'; storageKey: string; mimeType: string; size: number };

/**
 * Файл записи — только сотруднику, который видит запись со звонком. Клиенту
 * личного кабинета запись разговора не отдаётся: это внутренний материал.
 */
export async function callRecordingFor(viewer: Viewer, actionId: number, db: Db = pool): Promise<RecordingAccess> {
  const acc = await accountId();
  const row = (await db.query<{
    recordId: number;
    status: RecordingStatus | null;
    storageKey: string | null;
    mimeType: string | null;
    size: number | null;
    mirroredStatus?: string | null;
    expired?: boolean | null;
  }>(
    `SELECT a.record_id AS "recordId", p.status, p.storage_key AS "storageKey", p.mime_type AS "mimeType", p.size_bytes AS size,
            a.payload->'call'->'recording'->>'status' AS "mirroredStatus",
            COALESCE(p.expires_at IS NOT NULL AND p.expires_at <= now(), false) AS expired
     FROM record_actions a JOIN records r ON r.id=a.record_id LEFT JOIN phone_call_recordings p ON p.action_id=a.id AND p.account_id=r.account_id
     WHERE r.account_id=$1 AND a.id=$2 AND ${CALL_ACTION}`, [acc, actionId])).rows[0];
  if (!row) return { kind: 'missing' };
  if (!viewer.isStaff) return { kind: 'forbidden' };
  const params: unknown[] = [row.recordId];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const readable = (await db.query(`SELECT 1 FROM records r WHERE r.id=$1 AND r.deleted_at IS NULL ${scope}`, params)).rows.length > 0;
  if (!readable) return { kind: 'forbidden' };
  if (row.expired === true || (row.status == null && row.mirroredStatus === 'expired')) {
    return { kind: 'unavailable', status: 'expired' };
  }
  if (row.status !== 'stored' || !row.storageKey) return { kind: 'unavailable', status: row.status === 'failed' ? 'failed' : row.status === 'pending' ? 'pending' : 'none' };
  return { kind: 'file', storageKey: row.storageKey, mimeType: row.mimeType ?? 'audio/mpeg', size: Number(row.size ?? 0) };
}
