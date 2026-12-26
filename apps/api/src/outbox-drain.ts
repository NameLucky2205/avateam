// Разбор очереди outbox: аварийный путь задания и предел прогона.
// Отдельно от worker.ts — чтобы проверить тестом без базы и без запуска петель.

/** Пометка неудачной попытки: backoff 30 с, после 5 попыток задание — 'dead'. */
export const FAIL_JOB_SQL =
  "UPDATE outbox SET attempts=attempts+1, available_at=now()+interval '30 seconds', " +
  "status=CASE WHEN attempts+1>=5 THEN 'dead' ELSE 'pending' END WHERE id=$1";

/** Сколько заданий разбираем за один прогон; остаток доберёт следующий тик. */
export const MAX_JOBS_PER_TICK = 100;

/** Минимум от pg.PoolClient, нужный аварийному пути. */
export interface JobClient {
  query(text: string, params?: unknown[]): Promise<unknown>;
}

/**
 * Аварийное завершение задания: снять транзакцию и отметить попытку.
 *
 * Обработчик, упавший на SQL-ошибке, оставляет транзакцию в состоянии aborted:
 * любой следующий запрос в ней получает 25P02. Раньше счётчик попыток
 * обновлялся прямо в ней — аварийная ветка бросала ещё раз, мимо всех catch,
 * attempts не рос, и после перезапуска воркер падал на том же задании снова.
 * Поэтому: ROLLBACK, затем инкремент отдельной (автокоммитной) командой.
 */
export async function failJob(client: JobClient, jobId: number): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    // Соединение могло умереть — о проблеме честно сообщит UPDATE ниже.
  }
  await client.query(FAIL_JOB_SQL, [jobId]);
}

export interface DrainResult {
  /** Сколько заданий разобрано успешно. */
  processed: number;
  /** Упёрлись в MAX_JOBS_PER_TICK — в очереди, вероятно, ещё есть работа. */
  hitLimit: boolean;
}

/**
 * Разбирать очередь, пока processOne находит работу (но не дольше предела).
 * Вместо прежней рекурсии через setImmediate, которая вместе с интервалом
 * плодила неограниченное число параллельных цепочек.
 */
export async function drainQueue(
  processOne: () => Promise<boolean>,
  maxJobs: number = MAX_JOBS_PER_TICK,
): Promise<DrainResult> {
  for (let i = 0; i < maxJobs; i++) {
    if (!(await processOne())) return { processed: i, hitLimit: false };
  }
  return { processed: maxJobs, hitLimit: true };
}
