// Страховочная сеть процесса API.
//
// Воркер, IMAP-петля и прочие фоновые циклы живут ВНУТРИ процесса API и
// запускаются как `void tick()` — их отклонённые промисы никто не ждёт. На
// Node 22 поведение по умолчанию — `--unhandled-rejections=throw`: одно такое
// отклонение роняет весь API, systemd поднимает его заново, и если причина
// повторяется на каждом прогоне — цикл перезапусков без внятного следа в журнале.
//
// Ошибки не глушим, а делаем видимыми:
//   • unhandledRejection — в журнал со стеком, процесс работает дальше: это почти
//     всегда сбой одного фонового прогона, ронять из-за него живые сессии незачем;
//   • uncaughtException — состояние процесса не гарантировано: в журнал и выход
//     с ненулевым кодом, чистый экземпляр поднимет systemd (Restart=always).

/** Минимум логгера, нужный сети (pino подходит как есть). */
export interface GuardLogger {
  error(obj: object, msg: string): void;
  fatal(obj: object, msg: string): void;
}

/** Минимум process, нужный сети, — чтобы проверить тестом без настоящего выхода. */
export interface GuardProcess {
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown;
  on(event: 'uncaughtException', listener: (err: Error) => void): unknown;
  exit(code: number): never;
}

/** Сколько ждём, чтобы журнал успел дописать буфер перед выходом. */
const EXIT_FLUSH_MS = 100;

export function installProcessGuards(logger: GuardLogger, proc: GuardProcess = process): void {
  proc.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    logger.error({ module: 'process', err }, 'необработанный отказ промиса — процесс продолжает работу');
  });
  proc.on('uncaughtException', (err) => {
    logger.fatal({ module: 'process', err }, 'необработанное исключение — процесс завершается');
    setTimeout(() => proc.exit(1), EXIT_FLUSH_MS).unref();
  });
}
