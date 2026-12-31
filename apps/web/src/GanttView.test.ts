// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import GanttView from './GanttView.vue';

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

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

async function mountGantt(records: Array<Record<string, unknown>>): Promise<void> {
  mocks.req.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/object-types/')) {
      return { key: 'task', name: 'Задачи', fields: [], statuses: [{ key: 'open', name: 'В работе', active: true }] };
    }
    if (url === '/api/records/search') {
      return { data: records, meta: { total: records.length } };
    }
    if (url.startsWith('/api/gantt/links')) {
      return [];
    }
    throw new Error(`Неожиданный запрос ${url}`);
  });
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(GanttView, { objectTypeKey: 'task' }) });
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

describe('GanttView — однодневные записи без времени в поясе организации (GitLab #679)', () => {
  it('не растягивает однодневную задачу 15.12 Якутска на 2 дня и не сдвигает голую дату / полночь UTC', async () => {
    await mountGantt([
      {
        id: 101, title: 'Однодневная Якутск', statusKey: 'open', statusName: 'В работе',
        startAt: '2026-12-14T15:00:00.000Z', dueAt: '2026-12-15T14:59:00.000Z',
        createdAt: '2026-12-14T15:00:00.000Z', assignees: [], data: {},
      },
      {
        id: 102, title: 'Голая дата', statusKey: 'open', statusName: 'В работе',
        startAt: '2026-12-15', dueAt: '2026-12-15',
        createdAt: '2026-12-14T15:00:00.000Z', assignees: [], data: {},
      },
      {
        id: 103, title: 'Полночь UTC', statusKey: 'open', statusName: 'В работе',
        startAt: '2026-12-15T00:00:00.000Z', dueAt: '2026-12-15T00:00:00.000Z',
        createdAt: '2026-12-14T15:00:00.000Z', assignees: [], data: {},
      },
    ]);

    const tracks = [...host!.querySelectorAll<HTMLElement>('[role="button"][aria-label]')];
    expect(tracks).toHaveLength(3);

    for (const [idx, title] of ['Однодневная Якутск', 'Голая дата', 'Полночь UTC'].entries()) {
      const track = tracks[idx]!;
      expect(track.getAttribute('aria-label')).toBe(`${title} · вт 15 дек → вт 15 дек`);
      const bar = track.querySelector<HTMLElement>('[title]')!;
      expect(bar.getAttribute('title')).toBe(`${title} · вт 15 дек → вт 15 дек`);
      // Длина полосы ровно 1 день (DAY_WIDTH=32, 32 - 4 = 28px), а не 2 дня (60px).
      expect(bar.style.width).toBe('28px');
      // Задача на «сегодня» (15.12 по Якутску) не помечена просроченной.
      expect(bar.className).not.toContain('ring-destructive/70');
    }
  });
});
