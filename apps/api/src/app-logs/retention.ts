// Уборка журнала: записи старше LOG_DB_RETENTION_DAYS (по умолчанию 30 дней).
// Зовётся из воркера раз в сутки и вскоре после старта — выкладка
// перезапускает процесс чаще, чем раз в сутки, и без прогона на старте уборка
// могла бы не наступать никогда.
//
// Ошибку уборки пишем в stderr, а не логгером: она означает, что база логов
// недоступна, и запись о ней в ту же базу никуда бы не дошла.

import { appLogsRuntime, warnToStderr } from './runtime.js';
import { purgeOldLogs } from './store.js';

export const APP_LOGS_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const APP_LOGS_SWEEP_STARTUP_DELAY_MS = 5 * 60 * 1000;

/** Удалить старое; без подключённой базы логов — ничего не делает. Не бросает. */
export async function sweepAppLogs(): Promise<number> {
  const rt = appLogsRuntime();
  if (!rt) return 0;
  try {
    return await purgeOldLogs(rt.pool, rt.config.retentionDays);
  } catch (err) {
    warnToStderr(`журнал приложения: уборка старых записей не удалась: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}
