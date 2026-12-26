import './runtime/preload-env.js';
import { resolveProcessRole, shutdownTimeout, startForRole } from './runtime/roles.js';

// Validate before importing anything that creates pools, logs, timers or a listener.
const role = resolveProcessRole('worker', process.env.AVATEAM_PROCESS_ROLE);
const timeoutMs = shutdownTimeout(process.env.AVATEAM_SHUTDOWN_TIMEOUT_MS);
const [{ startBackground }, { createLifecycle }, { closeDatabasePools }, { logger, takeLogShutdownOwnership }, { installProcessGuards }] = await Promise.all([
  import('./runtime/background.js'),
  import('./runtime/lifecycle.js'),
  // eslint-disable-next-line no-restricted-syntax -- роль процесса проверяется до инициализации пулов БД (импортируется только closeDatabasePools)
  import('./db.js'),
  import('./logger.js'),
  import('./process-guards.js'),
]);

let background: ReturnType<typeof startBackground> | undefined;
const lifecycle = createLifecycle({
  stopBackground: () => background?.stop() ?? Promise.resolve(),
  closeDatabase: closeDatabasePools,
  closeLogs: takeLogShutdownOwnership(),
  logger,
  timeoutMs,
});
installProcessGuards(logger);
startForRole(role, () => { throw new Error('Worker entrypoint cannot start HTTP'); },
  () => { background = startBackground(); }, () => lifecycle.isDraining);
logger.info({ role: 'worker' }, 'background worker started');
