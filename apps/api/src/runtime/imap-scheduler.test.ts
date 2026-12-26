import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ sync: vi.fn() }));
vi.mock('../email/imap-ingest.js', () => ({ syncAllEnabled: mocks.sync }));
vi.mock('../logger.js', () => ({ log: () => ({ info: vi.fn(), error: vi.fn() }) }));
import { startImapLoop, stopImapLoop } from '../email/imap-loop.js';

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(async () => { await stopImapLoop(); vi.useRealTimers(); });

describe('IMAP timer ownership', () => {
  it('clears the startup timer together with the interval', async () => {
    const loop = startImapLoop();
    expect(startImapLoop()).toBe(loop);
    expect(vi.getTimerCount()).toBe(2);
    await loop.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it('waits for the active sync and does not start another loop during drain', async () => {
    let finish!: (count: number) => void;
    mocks.sync.mockReturnValue(new Promise<number>((resolve) => { finish = resolve; }));
    const loop = startImapLoop();
    await vi.advanceTimersByTimeAsync(15_000);
    const stopped = stopImapLoop();
    expect(startImapLoop()).toBe(loop);
    let done = false;
    void stopped.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(240_000);
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    expect(done).toBe(false);
    finish(0);
    await stopped;
    expect(done).toBe(true);
  });
});
