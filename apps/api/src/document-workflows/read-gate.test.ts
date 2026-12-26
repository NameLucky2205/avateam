import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it, vi } from 'vitest';
import { createWorkflowReadGate } from './read-gate.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

describe('workflow read admission', () => {
  it('serializes one actor while different tenants and actors proceed independently', async () => {
    const gate = createWorkflowReadGate();
    const pending = deferred();
    const second = vi.fn(async () => 2);
    const first = gate.run('tenant:actor', undefined, async () => { await pending.promise; return 1; });
    const queued = gate.run('tenant:actor', undefined, second);
    await flush();
    expect(second).not.toHaveBeenCalled();
    expect(await gate.run('other:actor', undefined, async () => 3)).toBe(3);
    expect(await gate.run('tenant:other', undefined, async () => 4)).toBe(4);
    pending.resolve();
    expect(await Promise.all([first, queued])).toEqual([1, 2]);
  });

  it('drops an abandoned queued request without starting its database work', async () => {
    const gate = createWorkflowReadGate();
    const pending = deferred();
    const first = gate.run('a', undefined, () => pending.promise);
    const controller = new AbortController();
    const work = vi.fn(async () => 2);
    const queued = gate.run('a', controller.signal, work);
    const rejected = expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await rejected;
    pending.resolve();
    await first;
    await flush();
    expect(work).not.toHaveBeenCalled();
    expect(await gate.run('a', undefined, async () => 3)).toBe(3);
  });

  it('does not release an active slot before abandoned database work actually finishes', async () => {
    const gate = createWorkflowReadGate();
    const pending = deferred();
    const controller = new AbortController();
    const first = gate.run('a', controller.signal, () => pending.promise);
    await flush();
    controller.abort();
    const work = vi.fn(async () => 2);
    const queued = gate.run('a', undefined, work);
    await flush();
    expect(work).not.toHaveBeenCalled();
    pending.resolve();
    await first;
    expect(await queued).toBe(2);
  });

  it('bounds pending requests and recovers after errors', async () => {
    const gate = createWorkflowReadGate(1);
    const pending = deferred();
    const first = gate.run('a', undefined, () => pending.promise);
    const failing = gate.run('a', undefined, async () => { throw new Error('offline'); });
    const rejected = expect(failing).rejects.toThrow('offline');
    await expect(gate.run('a', undefined, async () => 3)).rejects.toMatchObject({ status: 429, code: 'WORKFLOW_READ_BUSY' });
    pending.resolve();
    await first;
    await rejected;
    expect(await gate.run('a', undefined, async () => 4)).toBe(4);
  });

  it('preserves each queued request asynchronous permission context', async () => {
    const context = new AsyncLocalStorage<string>();
    const gate = createWorkflowReadGate();
    const pending = deferred();
    const first = context.run('old-context', () => gate.run('same-actor', undefined, async () => {
      await pending.promise;
      return context.getStore();
    }));
    const second = context.run('current-context', () => gate.run('same-actor', undefined, async () => context.getStore()));
    pending.resolve();
    expect(await Promise.all([first, second])).toEqual(['old-context', 'current-context']);
  });
});
