import { EventEmitter, once } from 'node:events';
import { createServer, get, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLifecycle, type LifecycleOptions } from './lifecycle.js';
import { closePools } from './pools.js';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};

function harness(overrides: Partial<LifecycleOptions> = {}) {
  const signals = new EventEmitter();
  const options = {
    stopBackground: vi.fn(async () => {}),
    closeDatabase: vi.fn(async () => {}),
    closeLogs: vi.fn(async (_timeoutMs: number) => {}),
    logger: { info: vi.fn(), error: vi.fn() },
    exit: vi.fn(),
    signals,
    timeoutMs: 1000,
    ...overrides,
  };
  const lifecycle = createLifecycle(options);
  cleanup.push(() => lifecycle.dispose());
  return { options, lifecycle, signals };
}

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
  vi.useRealTimers();
});

function portOf(server: Server): number {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('expected TCP listener');
  return address.port;
}

describe('graceful process lifecycle', () => {
  it('retains signal ownership and drains once before both pools and logs close', async () => {
    const work = deferred();
    const order: string[] = [];
    const h = harness({
      stopBackground: vi.fn(() => { order.push('stop'); return work.promise; }),
      closeDatabase: vi.fn(() => closePools([
        { end: async () => { order.push('app pool'); } },
        { end: async () => { order.push('bypass pool'); } },
      ])),
      closeLogs: vi.fn(async () => { order.push('logs'); }),
    });
    h.signals.emit('SIGTERM');
    h.signals.emit('SIGINT');
    h.signals.emit('SIGTERM');
    const stopped = h.lifecycle.shutdown();
    expect(h.lifecycle.shutdown()).toBe(stopped);
    expect(h.lifecycle.isDraining).toBe(true);
    expect(order).toEqual(['stop']);
    expect(h.options.stopBackground).toHaveBeenCalledTimes(1);
    expect(h.signals.listenerCount('SIGTERM')).toBe(1);
    work.resolve();
    await stopped;
    expect(order).toEqual(['stop', 'app pool', 'bypass pool', 'logs']);
    expect(h.options.exit).toHaveBeenCalledTimes(1);
    expect(h.options.exit).toHaveBeenCalledWith(0);
    expect(h.options.logger.info).toHaveBeenLastCalledWith(expect.any(Object), 'runtime shutdown complete');
    expect(h.options.closeLogs).toHaveBeenCalledWith(expect.any(Number));
  });

  it('lets a real in-flight HTTP response finish while refusing new connections', async () => {
    const entered = deferred();
    const finish = deferred();
    const background = deferred();
    const server = createServer((_req, res) => {
      entered.resolve();
      void finish.promise.then(() => res.end('finished'));
    });
    cleanup.push(() => { server.closeAllConnections(); server.close(); });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = portOf(server);
    const h = harness({ server, stopBackground: () => background.promise });
    const response = new Promise<string>((resolve, reject) => {
      get({ host: '127.0.0.1', port, agent: false }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (part) => { body += part; });
        res.on('end', () => resolve(body));
      }).on('error', reject);
    });
    await entered.promise;
    const stopped = h.lifecycle.shutdown();
    expect(server.listening).toBe(false);
    const refused = new Promise<void>((resolve, reject) => {
      get({ host: '127.0.0.1', port, agent: false }, () => reject(new Error('new connection accepted')))
        .on('error', () => resolve());
    });
    await refused;
    finish.resolve();
    expect(await response).toBe('finished');
    expect(h.options.closeDatabase).not.toHaveBeenCalled();
    background.resolve();
    await stopped;
    expect(h.options.closeDatabase).toHaveBeenCalledTimes(1);
    expect(h.options.exit).toHaveBeenCalledWith(0);
  });

  it('exits nonzero at the deadline without closing DB underneath an active job', async () => {
    vi.useFakeTimers();
    const work = deferred();
    const h = harness({ stopBackground: () => work.promise, timeoutMs: 50 });
    const stopped = h.lifecycle.shutdown();
    await vi.advanceTimersByTimeAsync(50);
    await stopped;
    expect(h.options.exit).toHaveBeenCalledTimes(1);
    expect(h.options.exit).toHaveBeenCalledWith(1);
    expect(h.options.closeDatabase).not.toHaveBeenCalled();
    expect(h.options.closeLogs).not.toHaveBeenCalled();
    work.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.options.closeDatabase).not.toHaveBeenCalled();
  });

  it('force-closes a stuck HTTP connection at the deadline', async () => {
    const entered = deferred();
    const server = createServer(() => entered.resolve());
    cleanup.push(() => { server.closeAllConnections(); server.close(); });
    const h = harness({ server, timeoutMs: 50 });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const closed = new Promise<void>((resolve) => {
      get({ host: '127.0.0.1', port: portOf(server), agent: false }).on('error', () => resolve());
    });
    await entered.promise;
    await h.lifecycle.shutdown();
    await closed;
    expect(h.options.closeDatabase).not.toHaveBeenCalled();
    expect(h.options.exit).toHaveBeenCalledWith(1);
  });

  it('attempts both pools and flushes the failure log when one pool rejects', async () => {
    const order: string[] = [];
    const h = harness({
      closeDatabase: () => closePools([
        { end: async () => { order.push('app pool'); throw new Error('pool failed'); } },
        { end: async () => { order.push('bypass pool'); } },
      ]),
      closeLogs: async () => { order.push('logs'); },
    });
    await h.lifecycle.shutdown();
    expect(order).toEqual(['app pool', 'bypass pool', 'logs']);
    expect(h.options.logger.error).toHaveBeenCalledWith(expect.any(Object), 'database shutdown failed');
    expect(h.options.exit).toHaveBeenCalledTimes(1);
    expect(h.options.exit).toHaveBeenCalledWith(1);
  });

  it('includes slow log closure in the same overall deadline', async () => {
    vi.useFakeTimers();
    const h = harness({ closeLogs: () => new Promise<void>(() => {}), timeoutMs: 50 });
    const stopped = h.lifecycle.shutdown();
    await vi.advanceTimersByTimeAsync(50);
    await stopped;
    expect(h.options.closeDatabase).toHaveBeenCalledTimes(1);
    expect(h.options.exit).toHaveBeenCalledWith(1);
  });
});
