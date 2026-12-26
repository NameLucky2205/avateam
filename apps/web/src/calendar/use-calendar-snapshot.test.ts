// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { CalendarEventsSnapshot, CalendarExternalSyncAccount } from '../api';
import { useCalendarSnapshot } from './use-calendar-snapshot';

let app: App | undefined;
let host: HTMLElement | undefined;
let state: ReturnType<typeof useCalendarSnapshot>;
const read = vi.fn<(signal: AbortSignal) => Promise<CalendarEventsSnapshot>>();
const visible = Object.getOwnPropertyDescriptor(document, 'hidden');

function snapshot(status: CalendarExternalSyncAccount['status'] = 'pending', title = 'Локальная встреча'): CalendarEventsSnapshot {
  return {
    events: [{ id: 'meeting:1', title, source: 'meeting', startAt: '2026-01-01T12:00:00Z', endAt: null,
      allDay: false, location: null, color: null, recordId: null, calendarAccountId: null }],
    externalSync: { accounts: [{ accountId: 4, provider: 'google', color: '#4285f4', status,
      refreshing: status === 'pending', lastSuccessAt: null, error: status === 'error' ? 'Нет связи' : null, retryAt: null }], pollAfterMs: 2000 },
  };
}

function mount(): void {
  host = document.createElement('div');
  app = createApp({ setup() { state = useCalendarSnapshot(read); return () => null; } });
  app.mount(host);
}

beforeEach(() => {
  vi.useFakeTimers();
  read.mockReset().mockResolvedValue(snapshot());
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  mount();
});
afterEach(() => {
  app?.unmount(); host?.remove(); app = undefined;
  vi.useRealTimers();
  if (visible) Object.defineProperty(document, 'hidden', visible);
  else Reflect.deleteProperty(document, 'hidden');
});

describe('снимок календаря опрашивается только пока внешние события обновляются', () => {
  it.each(['fresh', 'stale', 'error', 'unconfigured'] as const)('не создаёт фоновый опрос для состояния %s без активного обновления', async status => {
    read.mockResolvedValue(snapshot(status));
    await state.refresh();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('ограничивает частоту опроса и заменяет таймер при ручной проверке', async () => {
    const pending = snapshot();
    pending.externalSync.pollAfterMs = 1;
    read.mockResolvedValue(pending);
    await state.refresh();
    await vi.advanceTimersByTimeAsync(500);
    await state.refresh();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('сразу отдаёт локальные события, ждёт ответ перед следующим опросом и останавливается после успеха', async () => {
    await state.refresh();
    expect(state.events.value[0]?.title).toBe('Локальная встреча');
    let finish!: (value: CalendarEventsSnapshot) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20_000);
    window.dispatchEvent(new Event('focus'));
    expect(read).toHaveBeenCalledTimes(2);
    finish(snapshot('fresh')); await nextTick(); await nextTick();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('не теряет сохранённые события при сетевой ошибке и не опрашивает устоявшуюся ошибку провайдера', async () => {
    await state.refresh();
    read.mockRejectedValueOnce(new Error('Сеть недоступна'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(state.events.value[0]?.title).toBe('Локальная встреча');
    expect(state.error.value).toBe('Сеть недоступна');
    read.mockResolvedValue(snapshot('error'));
    await state.refresh();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('отменяет старое окно и игнорирует его запоздалый ответ', async () => {
    let finishOld!: (value: CalendarEventsSnapshot) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
    const oldRequest = state.refresh();
    const oldSignal = read.mock.calls[0]![0];
    read.mockResolvedValueOnce(snapshot('fresh', 'Текущее окно'));
    await state.refresh();
    expect(oldSignal.aborted).toBe(true);
    finishOld(snapshot('pending', 'Старое окно')); await oldRequest;
    expect(state.events.value[0]?.title).toBe('Текущее окно');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('не опрашивает скрытую вкладку, перечитывает при возвращении и убирает таймер при закрытии', async () => {
    await state.refresh();
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange')); await nextTick(); await nextTick();
    expect(read).toHaveBeenCalledTimes(2);
    app?.unmount(); app = undefined;
    await vi.advanceTimersByTimeAsync(30_000);
    window.dispatchEvent(new Event('focus'));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('не применяет ответ после закрытия календаря', async () => {
    let finish!: (value: CalendarEventsSnapshot) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = state.refresh();
    const signal = read.mock.calls[0]![0];
    app?.unmount(); app = undefined;
    expect(signal.aborted).toBe(true);
    finish(snapshot()); await pending;
    expect(state.events.value).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
