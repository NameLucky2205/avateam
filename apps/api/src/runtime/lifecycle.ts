import type { Server } from 'node:http';
import type { Socket } from 'node:net';

export interface LifecycleOptions {
  server?: Server;
  stopBackground(): Promise<void>;
  closeDatabase(): Promise<void>;
  closeLogs(timeoutMs: number): Promise<void>;
  logger: {
    info(obj: object, message: string): void;
    error(obj: object, message: string): void;
  };
  timeoutMs: number;
  signals?: {
    on(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
    removeListener(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
  };
  exit?(code: number): void;
}

/** A single, bounded owner of signals, listener, background jobs, pools and logs. */
export function createLifecycle(options: LifecycleOptions) {
  const signals = options.signals ?? process;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const sockets = new Set<Socket>();
  const onConnection = (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };
  options.server?.on('connection', onConnection);
  let draining = false;
  let expired = false;
  let shutdownPromise: Promise<void> | undefined;

  function shutdown(reason = 'shutdown'): Promise<void> {
    if (shutdownPromise) return shutdownPromise;
    draining = true;
    const deadline = Date.now() + options.timeoutMs;
    options.logger.info({ reason, timeoutMs: options.timeoutMs }, 'runtime draining');

    // Call every stopper now, before awaiting anything. server.close stops accepts
    // and drains existing responses, including SSE until the overall deadline.
    const httpDrained = new Promise<void>((resolve, reject) => {
      if (!options.server) return resolve();
      options.server.close((error) => {
        if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
        else resolve();
      });
    });
    let backgroundDrained: Promise<void>;
    try { backgroundDrained = options.stopBackground(); }
    catch (error) { backgroundDrained = Promise.reject(error); }

    let timer: NodeJS.Timeout;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        expired = true;
        options.server?.closeAllConnections();
        // Include upgraded connections, which closeAllConnections deliberately skips.
        for (const socket of sockets) socket.destroy();
        options.logger.error({ reason, timeoutMs: options.timeoutMs }, 'runtime shutdown deadline exceeded');
        resolve('timeout');
      }, options.timeoutMs);
    });

    const drained = (async (): Promise<'complete' | 'failed' | 'expired'> => {
      await Promise.all([httpDrained, backgroundDrained]);
      // In injected-exit tests a timed-out process stays alive: never close its
      // database later when an abandoned job finally returns.
      if (expired) return 'expired';
      let failed = false;
      try { await options.closeDatabase(); }
      catch (error) {
        failed = true;
        options.logger.error({ reason, error }, 'database shutdown failed');
      }
      if (expired) return 'expired';
      if (!failed) options.logger.info({ reason }, 'runtime shutdown complete');
      try { await options.closeLogs(Math.max(1, deadline - Date.now())); }
      catch { failed = true; } // The log sink is already closing; do not write to it again.
      return failed ? 'failed' : 'complete';
    })();

    shutdownPromise = Promise.race([drained, timedOut]).then((result) => {
      clearTimeout(timer);
      exit(result === 'complete' ? 0 : 1);
    }, (error: unknown) => {
      clearTimeout(timer);
      expired = true;
      options.server?.closeAllConnections();
      for (const socket of sockets) socket.destroy();
      options.logger.error({ reason, error }, 'runtime shutdown failed');
      exit(1);
    });
    return shutdownPromise;
  }

  const onTerm = () => { void shutdown('SIGTERM'); };
  const onInt = () => { void shutdown('SIGINT'); };
  // Keep handlers through drain so a second signal cannot bypass resource ordering.
  signals.on('SIGTERM', onTerm);
  signals.on('SIGINT', onInt);

  return {
    get isDraining() { return draining; },
    shutdown,
    /** Test/embedding cleanup; production retains handlers until process.exit. */
    dispose() {
      signals.removeListener('SIGTERM', onTerm);
      signals.removeListener('SIGINT', onInt);
      options.server?.removeListener('connection', onConnection);
    },
  };
}
