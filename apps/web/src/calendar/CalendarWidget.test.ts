// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { CalendarEvent } from '../api';
import { resetTaskViewScope, setTaskViewScope } from '../tasks/task-view-scope';
import CalendarWidget from './CalendarWidget.vue';

const { events, accounts, externalSync } = vi.hoisted(() => ({ events: vi.fn(), accounts: vi.fn(), externalSync: vi.fn() }));
vi.mock('../api', () => ({ api: { calendar: {
  snapshotEvents: async (...args: unknown[]) => ({ events: await events(...args), externalSync: externalSync() }), accounts,
} } }));
vi.mock('./calendar-timezone', async () => {
  const { ref } = await import('vue');
  return { calendarTimeZone: ref('Asia/Yakutsk'), loadCalendarTimeZone: vi.fn().mockResolvedValue('Asia/Yakutsk') };
});
vi.mock('./MeetingDialog.vue', () => ({ default: defineComponent({
  props: ['open'], emits: ['open-record'],
  setup: (props, { emit }) => () => props.open
    ? h('button', { 'data-open-crm-record': '', onClick: () => emit('open-record', 100) }, 'Открыть связь') : null,
}) }));
vi.mock('./CalendarAccountsDialog.vue', () => ({ default: defineComponent({ setup: () => () => null }) }));

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };
const task = (title: string): CalendarEvent => ({
  id: `task:${title}`, source: 'task', title, startAt: new Date().toISOString(), endAt: null,
  allDay: false, location: null, color: null, recordId: 7, calendarAccountId: null,
});

beforeEach(() => {
  resetTaskViewScope();
  vi.clearAllMocks();
  accounts.mockResolvedValue([]);
  events.mockResolvedValue([task('Моя задача')]);
  externalSync.mockReturnValue({ accounts: [], pollAfterMs: null });
});
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; host = undefined; });

describe('календарь обзора следует выбранному исполнителю', () => {
  it.each(['pending', 'error', 'stale', 'unconfigured'])('не объявляет календарь пустым, пока внешний источник %s', async status => {
    events.mockResolvedValue([]);
    externalSync.mockReturnValue({ accounts: [{
      accountId: 1, provider: 'outlook', color: '#0F6CBD', status, refreshing: status === 'pending',
      lastSuccessAt: null, error: status === 'stale' ? 'Выберите меньший период' : null, retryAt: null,
    }], pollAfterMs: null });
    host = document.createElement('div'); document.body.append(host);
    app = createApp(CalendarWidget); app.mount(host); await flush();
    expect(host.textContent).not.toContain('Нет событий');
    expect(host.textContent).not.toContain('На выбранный период задач и встреч нет');
    expect(host.querySelector('[data-calendar-sync-status]')).not.toBeNull();
    if (status === 'stale') expect(host.textContent).toContain('Выберите меньший период');
  });

  it('передаёт в запрос режим «Все» и открывает полный календарь на выбранной дате', async () => {
    const open = vi.fn();
    host = document.createElement('div'); document.body.append(host);
    app = createApp(CalendarWidget, { teamId: 8, onOpenAll: open }); app.mount(host);
    await flush();
    expect(events.mock.calls.at(-1)!.slice(2, 4)).toEqual(['mine', 8]);
    setTaskViewScope({ mode: 'all' });
    await flush();
    expect(events.mock.calls.at(-1)!.slice(2, 4)).toEqual(['all', 8]);
    host.querySelector<HTMLButtonElement>('[aria-label="Все события календаря"]')!.click();
    expect(open).toHaveBeenCalledWith('week', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
  });

  it('показывает пустое состояние, когда все источники успешно загружены', async () => {
    events.mockResolvedValue([]);
    externalSync.mockReturnValue({ accounts: [{
      accountId: 1, provider: 'outlook', color: '#0F6CBD', status: 'fresh', refreshing: false,
      lastSuccessAt: '2026-01-01T00:00:00Z', error: null, retryAt: null,
    }], pollAfterMs: null });
    host = document.createElement('div'); document.body.append(host);
    app = createApp(CalendarWidget); app.mount(host); await flush();
    expect(host.textContent).toContain('Нет событий');
  });

  it('сохраняет задачи при ошибке обновления и объясняет задержку внешнего календаря', async () => {
    externalSync.mockReturnValue({ accounts: [{
      accountId: 1, provider: 'outlook', color: '#0F6CBD', status: 'error', refreshing: false,
      lastSuccessAt: '2026-01-01T00:00:00Z', error: 'сервер недоступен', retryAt: '2026-12-01T10:00:00Z',
    }], pollAfterMs: null });
    host = document.createElement('div'); document.body.append(host);
    app = createApp(CalendarWidget); app.mount(host); await flush();
    expect(host.textContent).toContain('Моя задача');
    expect(host.textContent).toContain('Не удалось обновить события: сервер недоступен');
    expect(host.textContent).toContain('Повторная попытка — после');
    events.mockRejectedValueOnce(new Error('Нет связи'));
    host.querySelector<HTMLButtonElement>('[data-calendar-sync-status] button')!.click();
    await flush();
    expect(host.textContent).toContain('Нет связи');
    expect(host.textContent).toContain('Моя задача');
  });

  it('открывает CRM-запись из редактора встречи', async () => {
    const onOpenRecord = vi.fn();
    host = document.createElement('div'); document.body.append(host);
    app = createApp(CalendarWidget, { onOpenRecord }); app.mount(host);
    await flush();
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === 'Встреча')!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('[data-open-crm-record]')!.click();
    expect(onOpenRecord).toHaveBeenCalledWith(100);
  });

  it('убирает чужие задачи сразу при возврате к моим и игнорирует старый ответ «Все»', async () => {
    host = document.createElement('div'); document.body.append(host);
    app = createApp(CalendarWidget); app.mount(host);
    await flush();
    expect(host.textContent).toContain('Моя задача');
    const initialRequests = events.mock.calls.length;

    let finishAll!: (value: CalendarEvent[]) => void;
    events.mockImplementationOnce(() => new Promise<CalendarEvent[]>((resolve) => { finishAll = resolve; }));
    setTaskViewScope({ mode: 'all' });
    await flush();
    expect(host.textContent).not.toContain('Моя задача');

    events.mockResolvedValueOnce([task('Назначено только мне')]);
    setTaskViewScope({ mode: 'mine' });
    await flush();
    expect(host.textContent).toContain('Назначено только мне');

    finishAll([task('Чужая задача из старого ответа')]);
    await flush();
    expect(host.textContent).not.toContain('Чужая задача из старого ответа');
    expect(host.textContent).toContain('Назначено только мне');
    expect(events).toHaveBeenCalledTimes(initialRequests + 2);
  });

  it('отображает на поздней неделе продолжение встречи и точные сроки 00:00 и 21:00 по Якутску (#328)', async () => {
    const now = Date.now();
    const date = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
    events.mockResolvedValueOnce([
      { ...task('В полночь'), startAt: date + 'T00:00:00+09:00' },
      { ...task('Вечером'), startAt: date + 'T12:00:00Z' },
      { ...task('Длинная встреча'), source: 'meeting', id: 'meeting:2',
        startAt: new Date(now - 80 * 86400000).toISOString(), endAt: new Date(now + 9 * 86400000).toISOString() },
    ]);
    host = document.createElement('div'); document.body.append(host);
    app = createApp(CalendarWidget); app.mount(host); await flush();
    const rows = [...host.querySelectorAll('li')].map(li => li.textContent ?? '');
    expect(rows.find(t => t.includes('В полночь'))).toContain('00:00');
    expect(rows.find(t => t.includes('Вечером'))).toContain('21:00');
    expect(rows.filter(t => t.includes('Длинная встреча'))).toHaveLength(7);
  });

  it('показывает задачу со сроком датой как «весь день», а не «00:00» или «23:59» (GitLab #117)', async () => {
    const now = new Date(Date.now() + 9 * 3600000);
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    // Полночь, 23:59 и 15:00 в Asia/Yakutsk в пределах текущей недели
    const atMidnightYkt = new Date(`${y}-${m}-${d}T00:00:00+09:00`).toISOString();
    const atEndOfDayYkt = new Date(`${y}-${m}-${d}T23:59:00+09:00`).toISOString();
    const at1500Ykt = new Date(`${y}-${m}-${d}T15:00:00+09:00`).toISOString();
    events.mockResolvedValueOnce([
      {
        id: 'task:1', source: 'task', title: 'Задача датой (полночь)', startAt: atMidnightYkt, endAt: null,
        allDay: true, location: null, color: null, recordId: 1, calendarAccountId: null,
      },
      {
        id: 'task:2', source: 'task', title: 'Задача датой (конец дня)', startAt: atEndOfDayYkt, endAt: null,
        allDay: true, location: null, color: null, recordId: 2, calendarAccountId: null,
      },
      {
        id: 'meeting:1', source: 'meeting', title: 'Встреча весь день', startAt: atMidnightYkt, endAt: null,
        allDay: true, location: null, color: null, recordId: null, calendarAccountId: null,
      },
      {
        id: 'task:3', source: 'task', title: 'Задача со временем', startAt: at1500Ykt, endAt: null,
        allDay: false, location: null, color: null, recordId: 3, calendarAccountId: null,
      },
    ]);
    host = document.createElement('div'); document.body.append(host);
    app = createApp(CalendarWidget); app.mount(host);
    await flush();

    const rows = [...host.querySelectorAll('li')].map((li) => li.textContent ?? '');
    const rowMidnight = rows.find((t) => t.includes('Задача датой (полночь)'))!;
    const rowEndOfDay = rows.find((t) => t.includes('Задача датой (конец дня)'))!;
    const rowMeeting = rows.find((t) => t.includes('Встреча весь день'))!;
    const rowTimed = rows.find((t) => t.includes('Задача со временем'))!;

    expect(rowMidnight).toContain('весь день');
    expect(rowMidnight).not.toContain('00:00');
    expect(rowEndOfDay).toContain('весь день');
    expect(rowEndOfDay).not.toContain('23:59');
    expect(rowMeeting).toContain('весь день');
    expect(rowTimed).toContain('15:00');
    expect(rowTimed).not.toContain('весь день');
  });
});
