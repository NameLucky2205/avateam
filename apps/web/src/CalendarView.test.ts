// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import CalendarView from './CalendarView.vue';

const mocks = vi.hoisted(() => ({
  req: vi.fn(),
  tz: null as unknown as ReturnType<typeof ref<string>>,
  loadTz: vi.fn(),
}));

vi.mock('./http', async (original) => ({ ...await original<typeof import('./http')>(), req: mocks.req }));
vi.mock('./auth', () => ({ currentUser: { value: { id: 8 } }, authHeader: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }));
vi.mock('./records/RecordDetailSheet.vue', () => ({ default: () => null }));
vi.mock('./calendar/calendar-timezone', async () => {
  const vue = await import('vue');
  const tz = vue.ref('UTC');
  mocks.tz = tz;
  return {
    calendarTimeZone: tz,
    loadCalendarTimeZone: (...args: unknown[]) => mocks.loadTz(...args),
  };
});

let app: App | null = null;
let host: HTMLDivElement | null = null;
let searchBodies: Array<Record<string, unknown>> = [];

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

async function mountCalendar(records: Array<Record<string, unknown>>): Promise<void> {
  searchBodies = [];
  mocks.req.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/object-types/')) {
      return { key: 'task', name: 'Задачи', fields: [], statuses: [{ key: 'open', name: 'В работе', active: true }] };
    }
    if (url === '/api/records/search') {
      searchBodies.push(JSON.parse(String(init?.body)));
      return { data: records, meta: { total: records.length } };
    }
    throw new Error(`Неожиданный запрос ${url}`);
  });
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(CalendarView, { objectTypeKey: 'task' }) });
  app.mount(host);
  await flush();
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-15T12:00:00.000Z'));
  vi.clearAllMocks();
  mocks.tz.value = 'UTC';
  mocks.loadTz.mockImplementation(async () => {
    mocks.tz.value = 'Asia/Yakutsk';
    return 'Asia/Yakutsk';
  });
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = null;
  host = null;
  vi.useRealTimers();
});

describe('CalendarView — даты записей без времени в поясе организации (GitLab #679)', () => {
  it('раскладывает dueAt (23:59 Якутска), голую дату и полночь UTC строго на 15 декабря, а окно запрашивает в Asia/Yakutsk', async () => {
    await mountCalendar([
      {
        id: 1, title: 'Срок Якутск 23:59', statusKey: 'open', statusName: 'В работе',
        startAt: '2026-12-14T15:00:00.000Z', dueAt: '2026-12-15T14:59:00.000Z',
        createdAt: '2026-12-14T15:00:00.000Z', assignees: [], data: {},
      },
      {
        id: 2, title: 'Голая дата', statusKey: 'open', statusName: 'В работе',
        startAt: '2026-12-15', dueAt: '2026-12-15',
        createdAt: '2026-12-14T15:00:00.000Z', assignees: [], data: {},
      },
      {
        id: 3, title: 'Полночь UTC', statusKey: 'open', statusName: 'В работе',
        startAt: '2026-12-15T00:00:00.000Z', dueAt: '2026-12-15T00:00:00.000Z',
        createdAt: '2026-12-14T15:00:00.000Z', assignees: [], data: {},
      },
    ]);

    const dec14 = host!.querySelector('[data-calendar-date="2026-12-14"]')!;
    const dec15 = host!.querySelector('[data-calendar-date="2026-12-15"]')!;
    const dec16 = host!.querySelector('[data-calendar-date="2026-12-16"]')!;

    expect(dec15.textContent).toContain('Срок Якутск 23:59');
    expect(dec15.textContent).toContain('Голая дата');
    expect(dec15.textContent).toContain('Полночь UTC');
    expect(dec14.textContent).not.toContain('Срок Якутск 23:59');
    expect(dec14.textContent).not.toContain('Голая дата');
    expect(dec14.textContent).not.toContain('Полночь UTC');
    expect(dec16.textContent).not.toContain('Срок Якутск 23:59');

    // Границы окна 6 недель декабря 2026 (30.11.2026 00:00 — 11.01.2027 00:00 по Asia/Yakutsk).
    expect(searchBodies.length).toBeGreaterThanOrEqual(1);
    const serialized = JSON.stringify(searchBodies[0]);
    expect(serialized).toContain('2026-11-29T15:00:00.000Z');
    expect(serialized).toContain('2027-01-10T15:00:00.000Z');
  });
});
