// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, ref } from 'vue';
vi.mock('./auth', async () => ({ currentUser: (await import('vue')).ref({ id: 1 }) }));
vi.mock('./http', () => ({ req: vi.fn().mockResolvedValue({ ok: true }) }));
import { req } from './http';
import { presenceIdleSeconds, useActivityPresence } from './use-activity-presence';
let unmount: (() => void) | undefined;
afterEach(() => { unmount?.(); unmount = undefined; vi.useRealTimers(); vi.clearAllMocks(); });
describe('foreground activity heartbeat', () => {
  it('does not keep hidden or idle tabs online', () => {
    expect(presenceIdleSeconds(0, 30_000, false)).toBeNull();
    expect(presenceIdleSeconds(0, 120_000, true)).toBeNull();
    expect(presenceIdleSeconds(0, 3600_000, true)).toBeNull();
  });
  it('sends age of real interaction, so polling cannot extend it', () => {
    expect(presenceIdleSeconds(10_000, 40_000, true)).toBe(30);
    expect(presenceIdleSeconds(10_000, 100_000, true)).toBe(90);
    expect(presenceIdleSeconds(100_000, 100_000, true)).toBe(0);
  });
  it('stops sending for idle/hidden tabs, resumes on input, records navigation and cleans up timers', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-29T00:00:00Z'));
    Object.defineProperty(document, 'visibilityState', { configurable:true, value:'visible' });
    const view = ref('admin');
    const root = document.createElement('div'); document.body.append(root);
    const app = createApp({ setup() { useActivityPresence(() => ({view:view.value,recordId:null})); return () => h('div'); } });
    app.mount(root); unmount = () => { app.unmount(); root.remove(); };
    await vi.advanceTimersByTimeAsync(1000);
    expect(req).toHaveBeenCalledTimes(1);
    view.value = 'mail'; await vi.advanceTimersByTimeAsync(1000);
    expect(JSON.parse(vi.mocked(req).mock.calls.at(-1)![1]!.body as string).view).toBe('mail');
    await vi.advanceTimersByTimeAsync(120_000);
    const idleCalls = vi.mocked(req).mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(req).toHaveBeenCalledTimes(idleCalls);
    document.dispatchEvent(new KeyboardEvent('keydown'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(req).toHaveBeenCalledTimes(idleCalls+1);
    Object.defineProperty(document, 'visibilityState', { configurable:true, value:'hidden' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(req).toHaveBeenCalledTimes(idleCalls+1);
    unmount(); unmount = undefined;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(req).toHaveBeenCalledTimes(idleCalls+1);
  });
});
