import { describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ worker: vi.fn(), imap: vi.fn() }));
vi.mock('../worker.js', () => ({ startWorker: mocks.worker }));
vi.mock('../email/imap-loop.js', () => ({ startImapLoop: mocks.imap }));
import { startBackground } from './background.js';

describe('background composition lifecycle', () => {
  it('cannot restart a drained member until the entire group stops', async () => {
    let finishWorker!: () => void;
    const workerDraining = new Promise<void>((resolve) => { finishWorker = resolve; });
    const workerStop = vi.fn(() => workerDraining);
    const imapStop = vi.fn(async () => {});
    mocks.worker.mockReturnValueOnce({ stop: workerStop }).mockReturnValue({ stop: async () => {} });
    mocks.imap.mockReturnValue({ stop: imapStop });
    const group = startBackground();
    expect(startBackground()).toBe(group);
    const stopped = group.stop();
    expect(group.stop()).toBe(stopped);
    expect(workerStop).toHaveBeenCalledTimes(1);
    expect(imapStop).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(startBackground()).toBe(group);
    expect(mocks.worker).toHaveBeenCalledTimes(1);
    expect(mocks.imap).toHaveBeenCalledTimes(1);
    finishWorker();
    await stopped;
    const restarted = startBackground();
    expect(restarted).not.toBe(group);
    expect(mocks.worker).toHaveBeenCalledTimes(2);
    expect(mocks.imap).toHaveBeenCalledTimes(2);
    await restarted.stop();
  });
});
