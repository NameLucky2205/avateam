// Пакетный пересчёт вычисляемых полей (calc) существующих записей при создании
// или изменении формулы (#575). Вынесен в отдельный модуль (без правок calc.ts),
// чтобы избежать конфликтов и ограничивать время/блокировки на больших аккаунтах.

import { pool, tx, runWithAccount } from './db.js';
import { accountId, accountTimezone, getObjectTypeByKey, type ObjectType } from './metamodel.js';
import { computeCalcForRecord } from './calc.js';
import { log } from './logger.js';

const lg = log('calc');

/** Размер одного пакета записей, блокируемых и обновляемых в короткой транзакции. */
export const DEFAULT_CALC_BATCH_SIZE = 100;
/** Максимум записей, пересчитываемых синхронно в рамках HTTP-запроса. */
export const DEFAULT_CALC_SYNC_LIMIT = 500;
/** Предохранитель для фонового хвоста: защита от бесконечного обхода. */
export const DEFAULT_CALC_MAX_RECORDS = 100_000;

export interface CalcRecomputeOptions {
  batchSize?: number;
  syncLimit?: number;
  maxTotalRecords?: number;
  /** Запускать ли фоновое продолжение, если записей больше syncLimit (по умолчанию true). */
  continueInBackground?: boolean;
}

export interface CalcRecomputeResult {
  processed: number;
  updated: number;
  pending: boolean;
}

// Счётчик поколений пересчёта на пару (accountId, objectTypeKey): если формулу
// поправили повторно, пока предыдущий фоновый пересчёт ещё идёт, старый прогон
// аккуратно остановится перед следующим пакетом и не будет конкурировать с новым.
const activeGenerations = new Map<string, number>();

interface QueuedFlight {
  options: CalcRecomputeOptions;
  promise: Promise<CalcRecomputeResult>;
  resolve: (value: CalcRecomputeResult) => void;
  reject: (reason: unknown) => void;
}

interface SingleFlightSlot {
  queued: QueuedFlight | null;
}

// Single-flight сериализация на пару (accountId, objectTypeKey): параллельные
// HTTP-запросы не конкурируют за блокировки одних и тех же 100 строк, а
// объединяются в один последовательный прогон после завершения текущего.
const activeFlights = new Map<string, SingleFlightSlot>();
// Активная транзакция фонового пакета по ключу (чтобы новый sync-прогон не
// накладывался на ещё не завершившийся фоновый tx()).
const activeBackgroundBatches = new Map<string, Promise<unknown>>();

function bumpGeneration(acc: number, objectTypeKey: string): number {
  const key = `${acc}:${objectTypeKey}`;
  const next = (activeGenerations.get(key) ?? 0) + 1;
  activeGenerations.set(key, next);
  return next;
}

function isCurrentGeneration(acc: number, objectTypeKey: string, gen: number): boolean {
  return activeGenerations.get(`${acc}:${objectTypeKey}`) === gen;
}

function clearGenerationIfCurrent(acc: number, objectTypeKey: string, gen: number): void {
  const key = `${acc}:${objectTypeKey}`;
  if (activeGenerations.get(key) === gen) activeGenerations.delete(key);
}

/** Диагностический снимок внутренних карт (для unit-тестов отсутствия утечек). */
export function _activeRecomputeStateForTest(): { generations: number; flights: number } {
  return { generations: activeGenerations.size, flights: activeFlights.size };
}

function hasCalcFormulas(ot: ObjectType): boolean {
  return ot.fields.some((f) => {
    if (f.type !== 'calc') return false;
    const formula = (f.options as Record<string, unknown> | null | undefined)?.formula;
    return typeof formula === 'string' && formula.trim().length > 0;
  });
}

function positiveInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.trunc(value)
    : fallback;
}

interface ChunkOutcome {
  processed: number;
  updated: number;
  lastId: number;
  hasMore: boolean;
}

interface EvalClock {
  timeZone: string;
  now: Date;
}

async function processChunk(
  acc: number,
  ot: ObjectType,
  startAfterId: number,
  limit: number,
  batchSize: number,
  yieldBetweenBatches: boolean,
  isCancelled: () => boolean,
  evalClock: EvalClock,
  bgTrackKey?: string,
): Promise<ChunkOutcome> {
  let cursor = startAfterId;
  let processed = 0;
  let updated = 0;

  while (processed < limit) {
    if (isCancelled()) return { processed, updated, lastId: cursor, hasMore: false };

    const take = Math.min(batchSize, limit - processed);
    // Берём take + 1 id через keyset pagination (id > cursor), чтобы без лишнего
    // COUNT(*) знать, остались ли ещё записи после текущего пакета.
    const idRows = (await pool.query(
      `SELECT id
         FROM records
        WHERE account_id = $1
          AND object_type_id = $2
          AND deleted_at IS NULL
          AND id > $3
        ORDER BY id ASC
        LIMIT $4`,
      [acc, ot.id, cursor, take + 1],
    )).rows as { id: number }[];

    const reachedEnd = idRows.length <= take;
    const ids = idRows.slice(0, take).map((r) => Number(r.id));
    if (!ids.length) return { processed, updated, lastId: cursor, hasMore: false };

    const runBatch = () => tx(async (c) => {
      const rows = (await c.query(
        `SELECT id, data
           FROM records
          WHERE account_id = $1 AND id = ANY($2::bigint[]) AND deleted_at IS NULL
          ORDER BY id ASC
            FOR UPDATE`,
        [acc, ids],
      )).rows as { id: number; data: Record<string, unknown> | null }[];

      let changedCount = 0;
      for (const row of rows) {
        const recId = Number(row.id);
        const currentData = (row.data && typeof row.data === 'object' ? row.data : {}) as Record<string, unknown>;
        // Передаём заранее вычисленный timeZone/now и текущее соединение c,
        // чтобы внутри tx() не бралось второе соединение из пула (pool self-deadlock).
        const calc = await computeCalcForRecord(ot, currentData, recId, {
          timeZone: evalClock.timeZone,
          now: evalClock.now,
          db: c,
        });

        let changed = false;
        for (const [k, v] of Object.entries(calc)) {
          if (currentData[k] !== v) {
            changed = true;
            break;
          }
        }
        if (!changed) continue;

        const merged = { ...currentData, ...calc };
        await c.query(
          'UPDATE records SET data = $1, updated_at = now() WHERE id = $2 AND account_id = $3',
          [JSON.stringify(merged), recId, acc],
        );
        changedCount += 1;
      }
      return changedCount;
    });

    let batchUpdated: number;
    if (bgTrackKey) {
      const batchPromise = runBatch();
      activeBackgroundBatches.set(bgTrackKey, batchPromise);
      try {
        batchUpdated = await batchPromise;
      } finally {
        if (activeBackgroundBatches.get(bgTrackKey) === batchPromise) {
          activeBackgroundBatches.delete(bgTrackKey);
        }
      }
    } else {
      batchUpdated = await runBatch();
    }

    processed += ids.length;
    updated += batchUpdated;
    cursor = ids[ids.length - 1]!;

    if (reachedEnd) return { processed, updated, lastId: cursor, hasMore: false };
    if (processed >= limit) return { processed, updated, lastId: cursor, hasMore: true };

    if (yieldBetweenBatches) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  return { processed, updated, lastId: cursor, hasMore: false };
}

async function executeRecompute(
  acc: number,
  objectTypeKey: string,
  options: CalcRecomputeOptions,
): Promise<CalcRecomputeResult> {
  const gen = bumpGeneration(acc, objectTypeKey);
  const isCancelled = () => !isCurrentGeneration(acc, objectTypeKey, gen);
  let handedOffToBackground = false;

  try {
    const ot = await getObjectTypeByKey(objectTypeKey);
    if (!ot || !hasCalcFormulas(ot)) {
      return { processed: 0, updated: 0, pending: false };
    }

    const batchSize = positiveInt(options.batchSize, DEFAULT_CALC_BATCH_SIZE);
    const syncLimit = positiveInt(options.syncLimit, DEFAULT_CALC_SYNC_LIMIT);
    const maxTotal = Math.max(syncLimit, positiveInt(options.maxTotalRecords, DEFAULT_CALC_MAX_RECORDS));
    const continueInBackground = options.continueInBackground !== false;

    // Разрешаем часовой пояс и «сейчас» один раз ДО tx(), чтобы внутри транзакции
    // никогда не вызывать accountTimezone() и не удерживать два соединения пула.
    const timeZone = await accountTimezone();
    const now = new Date();

    const key = `${acc}:${ot.key}`;
    const bgBatch = activeBackgroundBatches.get(key);
    if (bgBatch) await bgBatch.catch(() => undefined);

    const syncOutcome = await processChunk(
      acc, ot, 0, syncLimit, batchSize, false, isCancelled, { timeZone, now },
    );

    if (!syncOutcome.hasMore || isCancelled()) {
      return { processed: syncOutcome.processed, updated: syncOutcome.updated, pending: false };
    }

    const remainingBudget = maxTotal - syncOutcome.processed;
    if (!continueInBackground || remainingBudget <= 0) {
      return { processed: syncOutcome.processed, updated: syncOutcome.updated, pending: true };
    }

    handedOffToBackground = true;
    // Хвост пересчитываем асинхронно с привязкой к аккаунту (ALS), отдавая цикл событий между пакетами.
    setImmediate(() => {
      void runWithAccount(acc, async () => {
        try {
          const freshOt = await getObjectTypeByKey(ot.key);
          if (!freshOt || !hasCalcFormulas(freshOt) || isCancelled()) return;
          const tailTimeZone = await accountTimezone();
          const tail = await processChunk(
            acc,
            freshOt,
            syncOutcome.lastId,
            remainingBudget,
            batchSize,
            true,
            isCancelled,
            { timeZone: tailTimeZone, now },
            key,
          );
          if (tail.hasMore) {
            lg.warn(
              { accountId: acc, objectTypeKey: ot.key, processed: syncOutcome.processed + tail.processed, maxTotal },
              'background calc recompute reached maxTotalRecords cap',
            );
          }
        } catch (err) {
          lg.error({ err, accountId: acc, objectTypeKey: ot.key }, 'background calc recompute failed');
        } finally {
          clearGenerationIfCurrent(acc, objectTypeKey, gen);
        }
      });
    });

    return { processed: syncOutcome.processed, updated: syncOutcome.updated, pending: true };
  } finally {
    if (!handedOffToBackground) {
      clearGenerationIfCurrent(acc, objectTypeKey, gen);
    }
  }
}

function startFlight(
  acc: number,
  objectTypeKey: string,
  options: CalcRecomputeOptions,
  queuedResolve?: (value: CalcRecomputeResult) => void,
  queuedReject?: (reason: unknown) => void,
): Promise<CalcRecomputeResult> {
  const key = `${acc}:${objectTypeKey}`;
  const slot: SingleFlightSlot = { queued: null };
  activeFlights.set(key, slot);

  return (async () => {
    try {
      const result = await executeRecompute(acc, objectTypeKey, options);
      queuedResolve?.(result);
      return result;
    } catch (err) {
      if (queuedReject) {
        queuedReject(err);
        return undefined as unknown as CalcRecomputeResult;
      }
      throw err;
    } finally {
      const next = slot.queued;
      if (next) {
        // Синхронно переводим слот на один объединённый отложенный прогон без зазора
        // и явно сохраняем tenant-контекст аккаунта (ALS).
        void runWithAccount(acc, () => startFlight(acc, objectTypeKey, next.options, next.resolve, next.reject));
      } else if (activeFlights.get(key) === slot) {
        activeFlights.delete(key);
      }
    }
  })();
}

/**
 * Пересчитать все вычисляемые поля существующих записей указанного типа объекта.
 *
 * Первые `syncLimit` записей (по умолчанию 500, пакетами по 100 в коротких транзакциях)
 * пересчитываются синхронно, чтобы на обычных аккаунтах данные сразу были актуальны.
 * Если записей больше — остаток продолжает пересчитываться пакетами в фоне
 * (в контексте того же аккаунта через runWithAccount), не блокируя HTTP-ответ и таблицы.
 */
export async function recomputeCalcForObjectType(
  objectTypeKey: string,
  options: CalcRecomputeOptions = {},
): Promise<CalcRecomputeResult> {
  const acc = await accountId();
  const key = `${acc}:${objectTypeKey}`;
  const existing = activeFlights.get(key);

  if (existing) {
    // Прерываем дальнейшие пакеты текущего прогона и объединяем все параллельные
    // запросы в один последовательный повторный прогон по завершении активного.
    bumpGeneration(acc, objectTypeKey);
    if (existing.queued) {
      existing.queued.options = options;
      return existing.queued.promise;
    }
    let resolve!: (value: CalcRecomputeResult) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<CalcRecomputeResult>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    existing.queued = { options, promise, resolve, reject };
    return promise;
  }

  return startFlight(acc, objectTypeKey, options);
}
