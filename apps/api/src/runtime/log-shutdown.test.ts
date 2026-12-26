import { describe, expect, it, vi } from 'vitest';
import { flushOnShutdown, type AppLogsRuntime } from '../app-logs/runtime.js';

describe('standalone log shutdown compatibility', () => {
  it('returns a detacher so lifecycle signals do not race the legacy re-signal handler', () => {
    const beforeTerm = process.listenerCount('SIGTERM');
    const beforeInt = process.listenerCount('SIGINT');
    const close = vi.fn();
    const detach = flushOnShutdown({ close } as unknown as AppLogsRuntime);
    try {
      expect(process.listenerCount('SIGTERM')).toBe(beforeTerm + 1);
      expect(process.listenerCount('SIGINT')).toBe(beforeInt + 1);
      detach();
      detach();
      expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);
      expect(process.listenerCount('SIGINT')).toBe(beforeInt);
      expect(close).not.toHaveBeenCalled();
    } finally { detach(); }
  });
});
