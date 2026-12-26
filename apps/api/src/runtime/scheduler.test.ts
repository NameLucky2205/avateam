import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScheduler } from './scheduler.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('tracked scheduler', () => {
  it('clears intervals and startup timeouts synchronously and stops idempotently', async () => {
    const run = vi.fn();
    const scheduler = createScheduler(vi.fn());
    scheduler.every(run, 100);
    scheduler.after(run, 50);
    const stopped = scheduler.stop();
    expect(scheduler.stop()).toBe(stopped);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    await stopped;
    expect(run).not.toHaveBeenCalled();
    expect(scheduler.state).toBe('stopped');
    expect(() => scheduler.every(run, 10)).toThrow('after stop');
  });

  it('waits for an active startup job and prevents new interval runs during drain', async () => {
    let finish!: () => void;
    const run = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const scheduler = createScheduler(vi.fn());
    scheduler.after(run, 5);
    scheduler.every(run, 100);
    await vi.advanceTimersByTimeAsync(5);
    const stopped = scheduler.stop();
    const drained = vi.fn();
    void stopped.then(drained);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(drained).not.toHaveBeenCalled();
    expect(scheduler.state).toBe('stopping');
    finish();
    await stopped;
    expect(drained).toHaveBeenCalledTimes(1);
  });

  it('handles rejected jobs and even failing error reporters without an unhandled promise', async () => {
    const error = new Error('job failed');
    const report = vi.fn(() => { throw new Error('report failed'); });
    const scheduler = createScheduler(report);
    scheduler.after(() => Promise.reject(error), 5);
    await vi.advanceTimersByTimeAsync(5);
    await scheduler.stop();
    expect(report).toHaveBeenCalledWith(error);
    expect(scheduler.state).toBe('stopped');
  });
});
