// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { CalendarEvent, CalendarSuggestion } from '../api';
import { zonedParts } from '@avateam/shared';
import CalendarGrid from './CalendarGrid.vue';
import { resetTaskViewScope, setTaskViewScope } from '../tasks/task-view-scope';

const { events, externalSync, suggestions, dismissSuggestion, toastError, updateRecord } = vi.hoisted(() => ({
  events: vi.fn(), externalSync: vi.fn(), suggestions: vi.fn(), dismissSuggestion: vi.fn(), toastError: vi.fn(), updateRecord: vi.fn(),
}));
vi.mock('../api', () => ({ api: { calendar: {
  snapshotEvents: async (...args: unknown[]) => ({ events: await events(...args), externalSync: externalSync() }),
  suggestions, dismissSuggestion,
}, updateRecord } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock('./calendar-timezone', async () => {
  const { ref } = await import('vue');
  return { calendarTimeZone: ref('Asia/Yakutsk'), loadCalendarTimeZone: vi.fn().mockResolvedValue('Asia/Yakutsk') };
});
vi.mock('./MeetingDialog.vue', () => ({ default: defineComponent({
  props: ['open', 'suggestion', 'prefill', 'pasteOnOpen'],
  emits: ['open-record'],
  setup: (props, { emit }) => () => props.open ? h('div', {
    'data-meeting-editor': '', 'data-suggestion': props.suggestion?.id ?? '',
    'data-paste': String(props.pasteOnOpen),
  }, [JSON.stringify(props.prefill), h('button', { 'data-open-crm-record': '', onClick: () => emit('open-record', 100) }, 'Открыть связь')]) : null,
}) }));
vi.mock('./ExternalEventDialog.vue', () => ({ default: defineComponent({ setup: () => () => null }) }));
vi.mock('./CalendarAccountsDialog.vue', () => ({ default: defineComponent({ setup: () => () => null }) }));

const item: CalendarSuggestion = {
  id: 'mail:71', source: 'mail', sourceId: 71, sourceTitle: 'Приглашение клиента', recordId: null,
  preview: 'Обсудим проект', title: 'Созвон с клиентом', startAt: null, endAt: null,
  allDay: false, location: null, joinUrl: 'https://telemost.yandex.ru/j/123', platformName: 'Телемост', fromIcs: false,
};
let app: App;
let host: HTMLDivElement;
const originalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
const flush = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };

function mount(onOpenRecord = vi.fn()): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(CalendarGrid, { onOpenRecord });
  app.mount(host);
}
function click(selector: string): void { host.querySelector<HTMLButtonElement>(selector)!.click(); }

beforeEach(() => {
  resetTaskViewScope();
  vi.clearAllMocks();
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, String(value)); },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  events.mockResolvedValue([]);
  externalSync.mockReturnValue({ accounts: [], pollAfterMs: null });
  suggestions.mockResolvedValue({ items: [item], truncated: false });
  dismissSuggestion.mockResolvedValue({ ok: true });
  history.replaceState({}, '', '/#view=calendar&caldate=2026-01-31');
});

describe('возврат к личному календарю при переносе задачи', () => {
  it('ошибка старого переноса не возвращает чужие задачи', async () => {
    const task = (id: number, title: string): CalendarEvent => ({
      id: `task:${id}`, source: 'task', recordId: id, title, startAt: '2026-01-30T03:00:00.000Z',
      endAt: null, allDay: false, location: null, color: null, calendarAccountId: null,
    });
    setTaskViewScope({ mode: 'all' });
    events.mockResolvedValue([task(1, 'Чужая задача')]);
    let rejectMove!: (error: Error) => void;
    updateRecord.mockImplementationOnce(() => new Promise((_, reject) => { rejectMove = reject; }));
    mount(); await flush();
    host.querySelector<HTMLButtonElement>('button[draggable="true"]')!.dispatchEvent(new Event('dragstart'));
    host.querySelector<HTMLElement>('[data-calendar-date="2026-01-31"]')!.dispatchEvent(new Event('drop'));
    await flush(); expect(updateRecord).toHaveBeenCalledTimes(1);
    events.mockResolvedValue([task(2, 'Моя задача')]);
    setTaskViewScope({ mode: 'mine' }); await flush();
    expect(host.textContent).toContain('Моя задача');
    rejectMove(new Error('Нет связи')); await flush();
    expect(host.textContent).toContain('Моя задача'); expect(host.textContent).not.toContain('Чужая задача');
  });
});

describe('ширина предложений настраивается без потери мобильной панели', () => {
  it('одно нажатие «Обновить календарь» обновляет события и предложения', async () => {
    mount(); await flush();
    events.mockClear();
    suggestions.mockClear();
    events.mockResolvedValueOnce([{
      id: 'task:11', source: 'task', recordId: 11, title: 'Новая задача', startAt: '2026-01-30T03:00:00.000Z',
      endAt: null, allDay: false, location: null, color: null, calendarAccountId: null,
    }]);
    suggestions.mockResolvedValueOnce({ items: [{ ...item, title: 'Новое предложение' }], truncated: false });
    click('[aria-label="Обновить календарь"]');
    await flush();
    expect(events).toHaveBeenCalledOnce();
    expect(suggestions).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('Новая задача');
    expect(host.textContent).toContain('Новое предложение');
  });

  it('клавиатура меняет ширину в пределах панели и сохраняет выбор', async () => {
    mount(); await flush();
    const separator = host.querySelector<HTMLElement>('[role="separator"]')!;
    expect(separator.getAttribute('aria-valuenow')).toBe('232');
    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await nextTick();
    expect(separator.getAttribute('aria-valuenow')).toBe('248');
    expect(window.localStorage.getItem('avateam.calendar.sidebar-width')).toBe('248');
    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); await nextTick();
    expect(separator.getAttribute('aria-valuenow')).toBe(separator.getAttribute('aria-valuemax'));
    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await nextTick();
    expect(separator.getAttribute('aria-valuenow')).toBe(separator.getAttribute('aria-valuemax'));
    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); await nextTick();
    expect(separator.getAttribute('aria-valuenow')).toBe('220');
    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); await nextTick();
    expect(separator.getAttribute('aria-valuenow')).toBe('220');
    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await nextTick();
    expect(separator.getAttribute('aria-valuenow')).toBe('232');
    expect(separator.getAttribute('aria-controls')).toBe('calendar-sidebar');
  });

  it('перетаскивание расширяет панель, отменённый жест возвращает прежнюю ширину', async () => {
    mount(); await flush();
    const separator = host.querySelector<HTMLElement>('[role="separator"]')!;
    separator.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, button: 0, clientX: 232, bubbles: true }));
    separator.dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, clientX: 1000, bubbles: true })); await nextTick();
    expect(separator.getAttribute('aria-valuenow')).toBe('520');
    separator.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 7, bubbles: true })); await nextTick();
    expect(separator.getAttribute('aria-valuenow')).toBe('232');
    separator.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 8, button: 0, clientX: 232, bubbles: true }));
    separator.dispatchEvent(new PointerEvent('pointermove', { pointerId: 8, clientX: 332, bubbles: true }));
    separator.dispatchEvent(new PointerEvent('pointerup', { pointerId: 8, bubbles: true })); await nextTick();
    expect(separator.getAttribute('aria-valuenow')).toBe('332');
    expect(window.localStorage.getItem('avateam.calendar.sidebar-width')).toBe('332');
  });

  it('кнопка расширяет панель одним кликом, мобильный переключатель продолжает открывать и закрывать её', async () => {
    mount(); await flush();
    click('[aria-label="Расширить панель предложений"]'); await nextTick();
    expect(host.querySelector('[role="separator"]')!.getAttribute('aria-valuenow')).toBe('380');
    click('[aria-label="Сузить панель предложений"]'); await nextTick();
    expect(host.querySelector('[role="separator"]')!.getAttribute('aria-valuenow')).toBe('232');
    const toggle = host.querySelector<HTMLButtonElement>('[aria-label="Предложения и мини-календарь"]')!;
    toggle.click(); await nextTick();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    click('[aria-label="Закрыть панель предложений"]'); await nextTick();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });
});
afterEach(() => {
  app?.unmount(); host?.remove();
  if (originalStorage) Object.defineProperty(window, 'localStorage', originalStorage);
  else Reflect.deleteProperty(window, 'localStorage');
});

describe('навигация календаря меняет реально показанный период', () => {
  it('переходит с января на февраль, переключает день, неделю и целый год', async () => {
    mount(); await flush();
    expect(host.querySelectorAll('[data-calendar-date]')).toHaveLength(42);
    click('[aria-label="Следующий период"]'); await flush();
    expect(host.querySelector('[data-calendar-title]')!.textContent?.toLowerCase()).toContain('февраль');
    expect(location.hash).toContain('caldate=2026-02-28');
    click('[data-calendar-mode="day"]'); await flush();
    expect(host.querySelector('[data-calendar-title]')!.textContent?.toLowerCase()).toContain('28 февраля');
    click('[aria-label="Следующий период"]'); await flush();
    expect(host.querySelector('[data-calendar-title]')!.textContent?.toLowerCase()).toContain('1 марта');
    click('[data-calendar-mode="week"]'); await flush();
    expect(location.hash).toContain('cal=week');
    click('[data-calendar-mode="year"]'); await flush();
    expect(host.querySelectorAll('[data-calendar-year] [data-calendar-mini-month]')).toHaveLength(12);
    const call = events.mock.calls.at(-1)!;
    expect(zonedParts(new Date(call[0]), 'Asia/Yakutsk').month).toBe(1);
    expect(zonedParts(new Date(call[1]), 'Asia/Yakutsk').year).toBe(2027);
    click('[data-calendar-year] [aria-label="Открыть апрель"]'); await flush();
    expect(host.querySelector('[data-calendar-mode="month"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[data-calendar-title]')!.textContent?.toLowerCase()).toContain('апрель');
  });

  it('мини-календарь позволяет сначала найти месяц, затем выбрать конкретный день', async () => {
    mount(); await flush();
    click('[aria-label="Следующий месяц в мини-календаре"]'); await flush();
    expect(host.querySelector('[data-calendar-title]')!.textContent?.toLowerCase()).toContain('январь');
    const mini = host.querySelector('#calendar-sidebar [data-calendar-mini-month]')!;
    const day = [...mini.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.getAttribute('aria-label')?.includes('15 февраля 2026'))!;
    day.click(); await flush();
    expect(location.hash).toContain('caldate=2026-02-15');
    expect(host.querySelector('[data-calendar-title]')!.textContent?.toLowerCase()).toContain('февраль');
  });
});

describe('предложения встреч доступны для проверки, добавления и скрытия', () => {
  it.each(['pending', 'error'])('не объявляет повестку пустой, пока внешний источник %s', async status => {
    history.replaceState({}, '', '/#view=calendar&cal=agenda&caldate=2026-01-31');
    externalSync.mockReturnValue({ accounts: [{
      accountId: 1, provider: 'google', color: '#4285f4', status, refreshing: status === 'pending',
      lastSuccessAt: null, error: status === 'error' ? 'Нет связи' : null, retryAt: null,
    }], pollAfterMs: null });
    mount(); await flush();
    expect(host.textContent).not.toContain('На эту неделю событий нет');
    expect(host.querySelector('[data-calendar-sync-status]')).not.toBeNull();
  });

  it('на поздней неделе длительной встречи показывает её продолжение', async () => {
    events.mockResolvedValue([{
      id: 'meeting:10', source: 'meeting', title: 'Пилотный проект', startAt: '2025-11-03T00:00:00.000Z',
      endAt: '2026-01-31T00:00:00.000Z', allDay: false, location: null, color: null, recordId: null, calendarAccountId: null,
    }]);
    mount(); await flush();
    expect(host.textContent).toContain('Пилотный проект');
  });

  it('показывает локальные встречи, пока внешний календарь обновляется', async () => {
    events.mockResolvedValue([{
      id: 'meeting:9', source: 'meeting', title: 'Локальная встреча', startAt: '2026-01-31T03:00:00.000Z',
      endAt: null, allDay: false, location: null, color: null, recordId: null, calendarAccountId: null,
    }]);
    externalSync.mockReturnValue({ accounts: [{
      accountId: 1, provider: 'google', color: '#4285f4', status: 'pending', refreshing: true,
      lastSuccessAt: null, error: null, retryAt: null,
    }], pollAfterMs: 30_000 });
    mount(); await flush();
    expect(host.textContent).toContain('Локальная встреча');
    expect(host.querySelector('[data-calendar-sync-status]')!.textContent).toContain('Загружаем внешние события');
  });

  it('открывает CRM-запись, выбранную во встрече', async () => {
    const onOpenRecord = vi.fn();
    mount(onOpenRecord); await flush();
    const accept = [...host.querySelectorAll<HTMLButtonElement>('[data-suggestion-id="mail:71"] button')].find((button) => button.textContent?.includes('Добавить'))!;
    accept.click(); await nextTick();
    click('[data-open-crm-record]');
    expect(onOpenRecord).toHaveBeenCalledWith(100);
  });

  it('передаёт источник и исходные данные в редактор, ссылка открывает импорт', async () => {
    mount(); await flush();
    expect(host.textContent).toContain('Укажите дату и время');
    const accept = [...host.querySelectorAll<HTMLButtonElement>('[data-suggestion-id="mail:71"] button')].find((button) => button.textContent?.includes('Добавить'))!;
    accept.click(); await nextTick();
    expect(host.querySelector('[data-meeting-editor]')!.getAttribute('data-suggestion')).toBe('mail:71');
    expect(host.querySelector('[data-meeting-editor]')!.textContent).toContain('https://telemost.yandex.ru/j/123');
    const paste = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Добавить по ссылке'))!;
    paste.click(); await nextTick();
    expect(host.querySelector('[data-meeting-editor]')!.getAttribute('data-paste')).toBe('true');
  });

  it('сбой скрытия оставляет предложение, успешное скрытие перечитывает список', async () => {
    mount(); await flush();
    dismissSuggestion.mockRejectedValueOnce(new Error('Нет связи'));
    click('[aria-label="Скрыть предложение Созвон с клиентом"]'); await flush();
    expect(toastError).toHaveBeenCalledWith('Нет связи');
    expect(host.querySelector('[data-suggestion-id="mail:71"]')).not.toBeNull();
    suggestions.mockResolvedValueOnce({ items: [], truncated: false });
    click('[aria-label="Скрыть предложение Созвон с клиентом"]'); await flush();
    expect(dismissSuggestion).toHaveBeenCalledWith('mail:71');
    expect(host.querySelector('[data-suggestion-id="mail:71"]')).toBeNull();
  });

  it('сообщает о сбое загрузки событий и даёт повторить запрос', async () => {
    events.mockRejectedValueOnce(new Error('Календарь недоступен'));
    mount(); await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Календарь недоступен');
    const retry = [...host.querySelectorAll<HTMLButtonElement>('[role="alert"] button')].find((button) => button.textContent === 'Повторить')!;
    retry.click(); await flush();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('запоздавший ответ предыдущего периода не заменяет текущие события', async () => {
    let resolveOld!: (value: CalendarEvent[]) => void;
    events.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    const current: CalendarEvent = {
      id: 'meeting:5', source: 'meeting', title: 'Текущая встреча', startAt: new Date(2026, 1, 28, 12).toISOString(),
      endAt: null, allDay: false, location: null, color: null, recordId: null, calendarAccountId: null,
    };
    events.mockResolvedValueOnce([current]);
    mount(); await nextTick();
    click('[aria-label="Следующий период"]'); await flush();
    resolveOld([{ ...current, title: 'Устаревшая встреча' }]); await flush();
    expect(host.textContent).toContain('Текущая встреча');
    expect(host.textContent).not.toContain('Устаревшая встреча');
  });

  it('относит событие после полуночи к дню личного пояса, а не браузера', async () => {
    const current: CalendarEvent = {
      id: 'meeting:6', source: 'meeting', title: 'Ночная встреча', startAt: '2026-01-31T17:30:00Z',
      endAt: null, allDay: false, location: null, color: null, recordId: null, calendarAccountId: null,
    };
    events.mockResolvedValueOnce([current]);
    mount(); await flush();
    expect(host.querySelector('[data-calendar-date="2026-02-01"]')!.textContent).toContain('Ночная встреча');
    expect(host.querySelector('[data-calendar-date="2026-02-01"]')!.textContent).toContain('02:30');
    expect(host.querySelector('[data-calendar-date="2026-01-31"]')!.textContent).not.toContain('Ночная встреча');
  });
});
