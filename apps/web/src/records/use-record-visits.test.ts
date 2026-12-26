// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
vi.mock('./record-presence-api', () => ({ recordPresenceApi: { visits: vi.fn() } }));
import { recordPresenceApi, type RecordVisit } from './record-presence-api';
import { useRecordVisits } from './use-record-visits';

let unmount: (() => void) | undefined;
const visit = (id: string): RecordVisit => ({ id, userId: 2, name: 'Анна', avatarUrl: null, enteredAt: '2026-11-20T00:00:00Z', lastSeenAt: '2026-11-20T00:00:00Z', leftAt: null, active: true });
function mount() {
  const id = ref(1); const open = ref(false);
  let state!: ReturnType<typeof useRecordVisits>;
  const host = document.createElement('div'); document.body.append(host);
  const app = createApp({ setup() { state = useRecordVisits(() => id.value, () => open.value); return () => h('div'); } });
  app.mount(host); unmount = () => { app.unmount(); host.remove(); };
  return { state, id, open };
}
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  vi.mocked(recordPresenceApi.visits).mockImplementation(async () => ({ items: [visit('3')], nextCursor: 'opaque==' }));
});
afterEach(() => { unmount?.(); unmount = undefined; vi.useRealTimers(); vi.clearAllMocks(); });
describe('история посещений записи', () => {
  it('грузится только при открытии и передаёт непрозрачный курсор следующей страницы', async () => {
    const { state, open } = mount(); expect(recordPresenceApi.visits).not.toHaveBeenCalled();
    open.value = true; await nextTick(); await nextTick();
    vi.mocked(recordPresenceApi.visits).mockResolvedValueOnce({ items: [visit('2')], nextCursor: null });
    await state.load(true);
    expect(recordPresenceApi.visits).toHaveBeenLastCalledWith(1, 'opaque==', expect.any(AbortSignal));
    expect(state.items.value.map((i) => i.id)).toEqual(['3', '2']);
  });
  it('ошибка страницы сохраняет уже полученные посещения и курсор для повтора', async () => {
    const { state, open } = mount(); open.value = true; await nextTick(); await nextTick();
    vi.mocked(recordPresenceApi.visits).mockRejectedValueOnce(new Error('offline'));
    await state.load(true);
    expect(state.items.value).toHaveLength(1); expect(state.nextCursor.value).toBe('opaque=='); expect(state.error.value).toBeTruthy();
    await state.load(true); expect(state.error.value).toBe('');
  });
  it('закрытая история не принимает опоздавший ответ', async () => {
    let resolve!: (value: { items: RecordVisit[]; nextCursor: null }) => void;
    vi.mocked(recordPresenceApi.visits).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const { state, open } = mount(); open.value = true; await nextTick();
    open.value = false; await nextTick(); resolve({ items: [visit('old')], nextCursor: null }); await nextTick();
    expect(state.items.value).toEqual([]);
  });
  it('смена записи сбрасывает страницы и не принимает старый ответ', async () => {
    let resolve!: (value: { items: RecordVisit[]; nextCursor: null }) => void;
    vi.mocked(recordPresenceApi.visits).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const { state, open, id } = mount(); open.value = true; await nextTick();
    id.value = 2; await nextTick(); await nextTick();
    resolve({ items: [visit('old')], nextCursor: null }); await nextTick();
    expect(state.items.value.map((i) => i.id)).toEqual(['3']);
  });
  it('долгий визит на более ранней странице обновляется вместе со всей открытой историей', async () => {
    const { state, open } = mount(); open.value = true; await nextTick(); await nextTick();
    vi.mocked(recordPresenceApi.visits).mockResolvedValueOnce({ items: [visit('2')], nextCursor: null });
    await state.load(true);
    vi.mocked(recordPresenceApi.visits)
      .mockResolvedValueOnce({ items: [visit('3')], nextCursor: 'opaque==' })
      .mockResolvedValueOnce({ items: [{ ...visit('2'), lastSeenAt: '2026-11-20T00:00:15Z' }], nextCursor: null });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(state.items.value.find((i) => i.id === '2')?.lastSeenAt).toBe('2026-11-20T00:00:15Z');
    expect(recordPresenceApi.visits).toHaveBeenLastCalledWith(1, 'opaque==', expect.any(AbortSignal));
  });
  it('повтор после ошибки обновления повторяет первую страницу, а не загружает более раннюю', async () => {
    const { state, open } = mount(); open.value = true; await nextTick(); await nextTick();
    vi.mocked(recordPresenceApi.visits).mockRejectedValueOnce(new Error('offline'));
    await state.load(); expect(state.error.value).toBeTruthy();
    await state.retry();
    expect(recordPresenceApi.visits).toHaveBeenLastCalledWith(1, null, expect.any(AbortSignal));
    expect(state.error.value).toBe('');
  });
  it('удалённый старый визит не заставляет фон обходить всю оставшуюся историю', async () => {
    const { state, open } = mount(); open.value = true; await nextTick(); await nextTick();
    vi.mocked(recordPresenceApi.visits).mockResolvedValueOnce({ items: [visit('2')], nextCursor: 'older==' });
    await state.load(true);
    const count = vi.mocked(recordPresenceApi.visits).mock.calls.length;
    vi.mocked(recordPresenceApi.visits)
      .mockResolvedValueOnce({ items: [visit('3')], nextCursor: 'opaque==' })
      .mockResolvedValueOnce({ items: [visit('1')], nextCursor: 'do-not-fetch' });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(recordPresenceApi.visits).toHaveBeenCalledTimes(count + 2);
    expect(state.items.value.map((i) => i.id)).toEqual(['3', '1']);
  });
});
