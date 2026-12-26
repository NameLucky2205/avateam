import { AsyncResource } from 'node:async_hooks';

interface PendingRead {
  start: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  cancel: () => void;
  queued: boolean;
}
interface ReadQueue { running: boolean; pending: PendingRead[] }

/** One projection per tenant/user; abandoned queued reads never reach the database. */
export function createWorkflowReadGate(maxPending = 2) {
  const queues = new Map<string, ReadQueue>();
  const cleanup = (key: string, queue: ReadQueue) => {
    if (!queue.running && !queue.pending.length && queues.get(key) === queue) queues.delete(key);
  };
  const next = (key: string, queue: ReadQueue): void => {
    if (queue.running) return;
    const item = queue.pending.shift();
    if (!item) { cleanup(key, queue); return; }
    item.queued = false;
    item.signal?.removeEventListener('abort', item.cancel);
    queue.running = true;
    void Promise.resolve().then(item.start).then(item.resolve, item.reject).finally(() => {
      queue.running = false;
      next(key, queue);
    });
  };
  return {
    run<T>(key: string, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
      if (signal?.aborted) return Promise.reject(signal.reason);
      let queue = queues.get(key);
      if (!queue) { queue = { running: false, pending: [] }; queues.set(key, queue); }
      if (queue.running && queue.pending.length >= maxPending) {
        return Promise.reject(Object.assign(new Error('Предыдущие запросы ещё выполняются. Повторите загрузку через несколько секунд.'), {
          status: 429, code: 'WORKFLOW_READ_BUSY',
        }));
      }
      const state = queue;
      return new Promise<T>((resolve, reject) => {
        const item: PendingRead = {
          start: AsyncResource.bind(work, 'workflow-read'), resolve: value => resolve(value as T), reject, signal, queued: true,
          cancel: () => {
            if (!item.queued) return;
            item.queued = false;
            const index = state.pending.indexOf(item);
            if (index >= 0) state.pending.splice(index, 1);
            signal?.removeEventListener('abort', item.cancel);
            reject(signal?.reason);
            cleanup(key, state);
          },
        };
        state.pending.push(item);
        signal?.addEventListener('abort', item.cancel, { once: true });
        next(key, state);
      });
    },
  };
}
