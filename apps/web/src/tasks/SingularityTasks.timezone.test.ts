// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import SingularityTasks from './SingularityTasks.vue';

const mocks = vi.hoisted(() => ({
  objectType: vi.fn(),
  createRecord: vi.fn(),
  updateRecord: vi.fn(),
  recordCounts: vi.fn(),
  fetchAllRecords: vi.fn(),
  loadCalendarTimeZone: vi.fn(),
  calendarTimeZone: null as unknown as ReturnType<typeof ref<string>>,
}));

vi.mock('../api', () => ({
  api: {
    objectType: mocks.objectType,
    createRecord: mocks.createRecord,
    updateRecord: mocks.updateRecord,
    recordCounts: mocks.recordCounts,
    setStatus: vi.fn(),
  },
}));
vi.mock('../records/server-query', () => ({
  dslContextOf: () => ({}),
  recordQuery: (x: unknown) => x,
  fetchAllRecords: mocks.fetchAllRecords,
}));
vi.mock('../auth', async () => {
  const { ref: mkRef } = await import('vue');
  return { currentUser: mkRef({ id: 7, role: 'member', name: 'Тест', login: 'qa', isStaff: true }) };
});
vi.mock('../calendar/calendar-timezone', async () => {
  const { ref: mkRef } = await import('vue');
  mocks.calendarTimeZone = mkRef('Asia/Yakutsk');
  return {
    calendarTimeZone: mocks.calendarTimeZone,
    loadCalendarTimeZone: (...args: unknown[]) => mocks.loadCalendarTimeZone(...args),
  };
});
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('./TaskDetailSheet.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./TaskScopeNote.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./TaskFilterPanel.vue', async () => {
  const { defineComponent, h: render } = await import('vue');
  return { default: defineComponent({ setup: (_, { slots }) => () => render('div', slots.default?.()) }) };
});
vi.mock('../dev/DevBlockedMoveDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../dev/DevReturnReasonDialog.vue', () => ({ default: { template: '<div />' } }));

const STATUSES = [
  { key: 'new', name: 'Новая', color: '#888', active: true, is_initial: true },
  { key: 'done', name: 'Выполнена', color: '#080', active: false, is_initial: false },
];

const makeTask = (id: number, title: string, dueAt: string | null) => ({
  id,
  title,
  statusKey: 'new',
  statusName: 'Новая',
  statusColor: '#888',
  data: {},
  assignees: [{ id: 7, name: 'Тест', role: 'assignee' }],
  dueAt,
  createdAt: '2026-10-01T00:00:00.000Z',
});

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async () => {
  for (let i = 0; i < 4; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();
  }
};

function mountView() {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(SingularityTasks) });
  app.mount(host);
}

beforeEach(() => {
  vi.useFakeTimers();
  // 2026-12-27T01:00:00Z:
  //   Asia/Yakutsk (UTC+9): 2026-12-27 10:00 (27 декабря)
  //   America/New_York (UTC-5): 2026-12-26 20:00 (26 декабря!)
  vi.setSystemTime(new Date('2026-12-27T01:00:00.000Z'));
  vi.clearAllMocks();
  mocks.calendarTimeZone.value = 'Asia/Yakutsk';
  mocks.loadCalendarTimeZone.mockImplementation(async () => mocks.calendarTimeZone.value);
  mocks.objectType.mockResolvedValue({ statuses: STATUSES });
  mocks.recordCounts.mockResolvedValue({ counts: { today: 5, plans: 0, inbox: 0, favorites: 0, someday: 0, all: 5, done: 0 } });
  mocks.createRecord.mockResolvedValue({ id: 999 });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
  vi.useRealTimers();
});

describe('SingularityTasks: сроки задач в часовом поясе профиля (#578)', () => {
  it('отображает чипы и группировку по поясу профиля Asia/Yakutsk независимо от часового пояса браузера', async () => {
    mocks.fetchAllRecords.mockResolvedValue({
      rows: [
        makeTask(1, 'Полночь UTC', '2026-11-05T00:00:00.000Z'),
        makeTask(2, 'Голая дата', '2026-11-05'),
        makeTask(3, 'Конец дня Якутска', '2026-11-05T14:59:00.000Z'),
        makeTask(4, 'Сегодня по Якутску', '2026-12-27T14:59:00.000Z'),
        makeTask(5, 'Вчера по Якутску', '2026-12-26T14:59:00.000Z'),
      ],
      total: 5,
      truncated: false,
    });

    mountView();
    await flush();

    const rowText = (id: number) => host!.querySelector(`[data-task-id="${id}"]`)?.textContent ?? '';

    // 2026-11-05T00:00:00Z в профиле Asia/Yakutsk всегда 05 нояб. 2026 г. 09:00 (никогда 04 нояб. 19:00 или 03:00).
    expect(rowText(1)).toContain('05 нояб. 2026');
    expect(rowText(1)).toContain('09:00');
    expect(rowText(1)).not.toContain('04 нояб.');
    expect(rowText(1)).not.toContain('19:00');

    // Голая дата YYYY-MM-DD не получает фантомного времени и не съезжает на предыдущий день.
    expect(rowText(2)).toContain('05 нояб. 2026');
    expect(rowText(2)).not.toMatch(/\d{2}:\d{2}/);

    // 23:59 в поясе профиля (весь день) отображается без фантомного времени в любом поясе браузера.
    expect(rowText(3)).toContain('05 нояб. 2026');
    expect(rowText(3)).not.toMatch(/\d{2}:\d{2}/);

    // «Сегодня» и «Вчера» считаются по Asia/Yakutsk (27 дек.), а не по браузеру.
    expect(rowText(4)).toContain('сегодня');
    expect(rowText(4)).not.toMatch(/\d{2}:\d{2}/);
    expect(rowText(5)).toContain('вчера');
    expect(rowText(5)).not.toMatch(/\d{2}:\d{2}/);
  });

  it('реагирует на смену часового пояса профиля (America/New_York vs Asia/Yakutsk)', async () => {
    mocks.calendarTimeZone.value = 'America/New_York';
    mocks.fetchAllRecords.mockResolvedValue({
      rows: [
        makeTask(10, 'Событие в полночь UTC', '2026-11-05T00:00:00.000Z'),
        makeTask(11, 'Сегодня по Нью-Йорку', '2026-12-27T04:59:00.000Z'), // 26 дек. 23:59 EST
      ],
      total: 2,
      truncated: false,
    });

    mountView();
    await flush();

    const rowText = (id: number) => host!.querySelector(`[data-task-id="${id}"]`)?.textContent ?? '';
    expect(rowText(10)).toContain('04 нояб. 2026');
    expect(rowText(10)).toContain('19:00');
    expect(rowText(11)).toContain('сегодня');
    expect(rowText(11)).not.toMatch(/\d{2}:\d{2}/);

    // При переключении профиля на Asia/Yakutsk пересчитывается без перезагрузки.
    mocks.calendarTimeZone.value = 'Asia/Yakutsk';
    await flush();
    expect(rowText(10)).toContain('05 нояб. 2026');
    expect(rowText(10)).toContain('09:00');
  });

  it('быстрое создание без даты ставит сегодняшнюю дату в поясе профиля Asia/Yakutsk', async () => {
    mocks.fetchAllRecords.mockResolvedValue({ rows: [], total: 0, truncated: false });
    mountView();
    await flush();

    const input = host!.querySelector<HTMLInputElement>('input[placeholder^="Новая задача"]')!;
    input.value = 'Проверить срок по профилю';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    await flush();

    expect(mocks.createRecord).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Проверить срок по профилю',
      dueAt: '2026-12-27',
    }));
  });
});
