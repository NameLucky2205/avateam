export interface Stoppable {
  /** Disable future work synchronously, then wait for work already in progress. */
  stop(): Promise<void>;
}

export interface Scheduler extends Stoppable {
  readonly state: 'running' | 'stopping' | 'stopped';
  every(task: () => unknown | Promise<unknown>, delayMs: number): NodeJS.Timeout;
  after(task: () => unknown | Promise<unknown>, delayMs: number): NodeJS.Timeout;
}

/** Own every timer and the actual promises it launches (including startup jobs). */
export function createScheduler(onError: (error: unknown) => void): Scheduler {
  const timers = new Set<NodeJS.Timeout>();
  const active = new Set<Promise<void>>();
  let state: Scheduler['state'] = 'running';
  let stopping: Promise<void> | undefined;

  function invoke(task: () => unknown | Promise<unknown>): void {
    if (state !== 'running') return;
    const work = Promise.resolve().then(() => {
      if (state === 'running') return task();
    }).then(() => undefined, (error: unknown) => {
      // Error reporting must not turn the tracked cleanup into an unhandled rejection.
      try { onError(error); } catch { /* The failed job is still settled. */ }
    });
    active.add(work);
    void work.then(() => { active.delete(work); });
  }

  return {
    get state() { return state; },
    every(task, delayMs) {
      if (state !== 'running') throw new Error('Cannot schedule work after stop');
      const timer = setInterval(() => invoke(task), delayMs);
      timers.add(timer);
      return timer;
    },
    after(task, delayMs) {
      if (state !== 'running') throw new Error('Cannot schedule work after stop');
      const timer = setTimeout(() => {
        timers.delete(timer);
        invoke(task);
      }, delayMs);
      timers.add(timer);
      return timer;
    },
    stop() {
      if (stopping) return stopping;
      state = 'stopping';
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      stopping = Promise.all([...active]).then(() => { state = 'stopped'; });
      return stopping;
    },
  };
}
