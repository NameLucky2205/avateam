import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { withWorkflowReadCancellation } from './read-request.js';

function response() {
  return Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false });
}

describe('workflow request cancellation', () => {
  it.each(['request', 'response'])('skips work when the %s was already closed', async which => {
    const res = response();
    res.destroyed = which === 'response';
    const work = vi.fn(async () => 1);
    await withWorkflowReadCancellation({ aborted: which === 'request' }, res, work);
    expect(work).not.toHaveBeenCalled();
    expect(res.listenerCount('close')).toBe(0);
  });

  it('aborts disconnected work and removes its listener', async () => {
    const res = response();
    let signal!: AbortSignal;
    const pending = withWorkflowReadCancellation({ aborted: false }, res, async current => {
      signal = current;
      await new Promise<void>((_resolve, reject) => current.addEventListener('abort', () => reject(current.reason), { once: true }));
    });
    res.emit('close');
    await pending;
    expect(signal.aborted).toBe(true);
    expect(res.listenerCount('close')).toBe(0);
  });

  it('does not swallow a genuine error from a connected request', async () => {
    const res = response();
    await expect(withWorkflowReadCancellation({ aborted: false }, res, async () => { throw new Error('database failed'); }))
      .rejects.toThrow('database failed');
    expect(res.listenerCount('close')).toBe(0);
  });

  it('does not cancel after a successful response has ended', async () => {
    const res = response();
    const result = await withWorkflowReadCancellation({ aborted: false }, res, async signal => {
      res.writableEnded = true;
      res.emit('close');
      expect(signal.aborted).toBe(false);
      return 42;
    });
    expect(result).toBe(42);
    expect(res.listenerCount('close')).toBe(0);
  });
});
