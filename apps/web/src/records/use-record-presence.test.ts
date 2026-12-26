// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref({ id: 1, isStaff: true }) }));
vi.mock('./record-presence-api', () => ({ recordPresenceApi: { touch: vi.fn(), leave: vi.fn().mockResolvedValue({ ok: true }) } }));
import { currentUser } from '../auth';
import { recordPresenceApi } from './record-presence-api';
import { useRecordPresence } from './use-record-presence';

const mounts: Array<() => void> = [];
const other = { userId: 2, name: 'Анна', avatarUrl: null, enteredAt: '2026-11-20T00:00:00Z', lastSeenAt: '2026-11-20T00:00:00Z' };
function mount(record = ref<number | null>(1)) {
  let state!: ReturnType<typeof useRecordPresence>;
  const host = document.createElement('div'); document.body.append(host);
  const app = createApp({ setup() { state = useRecordPresence(() => record.value); return () => h('div'); } });
  app.mount(host);
  const unmount = () => { app.unmount(); host.remove(); };
  mounts.push(unmount);
  return { state, record, unmount };
}
function visibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value });
  document.dispatchEvent(new Event('visibilitychange'));
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-20T00:00:00Z'));
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  currentUser.value = { id: 1, isStaff: true } as typeof currentUser.value;
  vi.mocked(recordPresenceApi.touch).mockImplementation(async () => ({ viewers: [other], serverTime: new Date().toISOString() }));
});
afterEach(() => { mounts.splice(0).forEach((fn) => fn()); vi.useRealTimers(); vi.clearAllMocks(); });

describe('присутствие в открытой записи', () => {
  it('сразу входит и продлевает тот же визит каждые 15 секунд', async () => {
    mount(); await nextTick();
    const first = vi.mocked(recordPresenceApi.touch).mock.calls[0]!;
    expect(first[0]).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(recordPresenceApi.touch).toHaveBeenCalledTimes(3);
    expect(vi.mocked(recordPresenceApi.touch).mock.calls.every((call) => call[1] === first[1])).toBe(true);
  });
  it('скрытие завершает визит; возвращение создаёт новый, скрытая вкладка не продлевается', async () => {
    mount(); await nextTick();
    const firstId = vi.mocked(recordPresenceApi.touch).mock.calls[0]![1];
    visibility('hidden');
    expect(recordPresenceApi.leave).toHaveBeenCalledWith(1, firstId);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recordPresenceApi.touch).toHaveBeenCalledTimes(1);
    visibility('visible'); await nextTick();
    expect(vi.mocked(recordPresenceApi.touch).mock.calls[1]![1]).not.toBe(firstId);
  });
  it('две панели имеют независимые визиты, закрытие одной не затрагивает вторую', async () => {
    const first = mount(); mount(); await nextTick();
    const [a, b] = vi.mocked(recordPresenceApi.touch).mock.calls;
    expect(a![1]).not.toBe(b![1]);
    first.unmount(); mounts.shift();
    expect(recordPresenceApi.leave).toHaveBeenCalledWith(1, a![1]);
    expect(recordPresenceApi.leave).not.toHaveBeenCalledWith(1, b![1]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(vi.mocked(recordPresenceApi.touch).mock.calls.at(-1)![1]).toBe(b![1]);
  });
  it('опоздавший ответ старой записи не показывает её сотрудников в новой', async () => {
    let resolve!: (value: { viewers: typeof other[]; serverTime: string }) => void;
    vi.mocked(recordPresenceApi.touch).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const { state, record } = mount();
    record.value = 2; await nextTick();
    resolve({ viewers: [{ ...other, name: 'Старая запись' }], serverTime: new Date().toISOString() });
    await nextTick(); await nextTick();
    expect(state.viewers.value.map((v) => v.name)).toEqual(['Анна']);
    expect(recordPresenceApi.leave).toHaveBeenCalledWith(1, expect.any(String));
  });
  it('при обрыве сети зелёные аватары исчезают по TTL с учётом времени сервера', async () => {
    const server = new Date('2026-11-20T10:00:00Z');
    vi.mocked(recordPresenceApi.touch).mockResolvedValueOnce({ viewers: [{ ...other, lastSeenAt: server.toISOString() }], serverTime: server.toISOString() });
    const { state } = mount(); await nextTick();
    expect(state.viewers.value).toHaveLength(1);
    vi.mocked(recordPresenceApi.touch).mockRejectedValue(new Error('offline'));
    await vi.advanceTimersByTimeAsync(45_000);
    expect(state.viewers.value).toHaveLength(0);
    expect(state.error.value).toBeTruthy();
  });
  it('после истёкшего визита серверный 409 приводит к новому UUID', async () => {
    vi.mocked(recordPresenceApi.touch).mockRejectedValueOnce(Object.assign(new Error('expired'), { status: 409 }));
    mount(); await vi.advanceTimersByTimeAsync(1);
    const calls = vi.mocked(recordPresenceApi.touch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]![1]).not.toBe(calls[1]![1]);
  });
  it('после размонтирования запрос отменяется, а heartbeat больше не запускается', async () => {
    const { unmount } = mount(); await nextTick();
    const count = vi.mocked(recordPresenceApi.touch).mock.calls.length;
    unmount(); mounts.shift();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recordPresenceApi.touch).toHaveBeenCalledTimes(count);
    expect(recordPresenceApi.leave).toHaveBeenCalledTimes(1);
  });
  it('внешний клиент не отправляет присутствие', async () => {
    currentUser.value = { id: 1, isStaff: false } as typeof currentUser.value;
    mount(); await vi.advanceTimersByTimeAsync(30_000);
    expect(recordPresenceApi.touch).not.toHaveBeenCalled();
  });
});
