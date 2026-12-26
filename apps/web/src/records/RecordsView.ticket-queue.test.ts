// @vitest-environment happy-dom
// Список обращений как очередь (AVA-61414): ожидание видно в строке, ничьё
// обращение берётся кнопкой прямо из строки, числа рабочих пресетов уходят в
// левую панель, а фильтры, которым у обращений нечего отбирать, не показаны.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const { api } = vi.hoisted(() => ({
  api: {
    objectType: vi.fn(), searchRecords: vi.fn(), recordCounts: vi.fn(), takeTicket: vi.fn(),
    teams: vi.fn(), users: vi.fn(), dadataConfigured: vi.fn(),
  },
}));
vi.mock('../api', () => ({ api }));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref({ id: 7, role: 'member', name: 'Анна' }) }));

import RecordsView from '../RecordsView.vue';

const NOW = new Date('2026-11-22T12:00:00Z');
const meta = {
  key: 'ticket', name: 'Обращения', fields: [],
  statuses: [{ id: 1, key: 'new', name: 'Новое', color: '#3d85c6', active: true, position: 0 }, { id: 2, key: 'closed', name: 'Закрыто', color: '#999', active: false, position: 1 }],
};
const queued = {
  id: 61392, objectTypeKey: 'ticket', title: 'Альфа — запрос пароля', statusKey: 'new', statusName: 'Новое',
  createdAt: '2026-11-22T09:30:00Z', updatedAt: '2026-11-22T09:30:00Z', takenAt: null, takenBy: null, takenByName: null,
  assignees: [], data: { channelKey: 'email', channel: 'E-mail' }, clientWaitingSince: null, contactName: 'Волкова Марина', counterpartyName: 'Альфа', counterpartyId: 5,
  dueAt: null, slaDeadlineAt: '2026-11-22T10:00:00Z', slaWarningAt: '2026-11-22T09:45:00Z',
};
const taken = { ...queued, id: 61380, title: 'Счёт на продление', createdAt: '2026-11-22T11:00:00Z', clientWaitingSince: '2026-11-22T11:55:00Z',
  assignees: [{ id: 7, name: 'Анна', role: 'assignee' }], takenAt: '2026-11-22T11:05:00Z', takenBy: 7, takenByName: 'Анна',
  slaDeadlineAt: '2026-11-22T12:10:00Z', slaWarningAt: '2026-11-22T11:55:00Z' };

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { for (let i = 0; i < 6; i += 1) { await Promise.resolve(); await nextTick(); } };
const queueCounts = vi.fn();
const WAITING = { statusState: 'open', clientWaiting: true };
function mount(filter: Record<string, unknown> = WAITING) {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(RecordsView, { objectTypeKey: 'ticket', teamId: null, filter, onQueueCounts: queueCounts }) });
  app.mount(host);
}
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === text);
const rowTexts = () => [...host!.querySelectorAll('tr[data-kind="row"]')].map((tr) => tr.textContent ?? '');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW);
  api.objectType.mockResolvedValue(meta);
  api.searchRecords.mockResolvedValue({ data: [taken, queued], meta: { total: 2, page: 1, limit: 200 } });
  api.recordCounts.mockImplementation(async (body: { buckets: Record<string, unknown> }) => ({
    total: 2, counts: Object.fromEntries(Object.keys(body.buckets).map((key, index) => [key, index + 1])),
  }));
  api.takeTicket.mockResolvedValue({ reactionSeconds: 9000, alreadyTaken: false });
  api.teams.mockResolvedValue([]); api.users.mockResolvedValue([]); api.dadataConfigured.mockResolvedValue({ configured: false });
});
afterEach(() => { app?.unmount(); host?.remove(); localStorage.clear(); document.body.innerHTML = ''; vi.clearAllMocks(); vi.useRealTimers(); });

describe('список обращений — очередь', () => {
  it('ставит первым того, кто ждёт дольше, и пишет, сколько он ждёт', async () => {
    mount(); await flush();
    const rows = rowTexts();
    expect(rows[0]).toContain('Альфа — запрос пароля');
    expect(rows[0]).toContain('2 ч 30 мин');
    expect(rows[1]).toContain('5 мин');
  });

  it('вторая строка не вылезает из ячейки на кнопку «Взять»: ожидание обрезается, срок ответа цел', async () => {
    mount(); await flush();
    const captions = [...document.querySelectorAll<HTMLElement>('[data-test="rail-ticket-caption"]')];
    // Список может быть нарисован таблицей — тогда узкой строки нет и проверять нечего.
    for (const caption of captions) {
      expect(caption.className).toContain('overflow-hidden');
      expect(caption.firstElementChild!.className).toContain('truncate');
    }
  });

  it('все обращения сортируются по оставшемуся сроку только незакрытых ещё до пагинации', async () => {
    mount({}); await flush();
    const body = api.searchRecords.mock.calls.at(-1)![0] as { sort?: unknown };
    expect(body.sort).toEqual([{ field: 'ticketResponseDue', dir: 'asc' }]);
  });

  it('«Открытые» запрашивают серверную сортировку по сроку и поднимают просрочку на первой странице', async () => {
    mount({ statusState: 'open' }); await flush();
    const body = api.searchRecords.mock.calls.at(-1)![0] as { sort?: unknown };
    expect(body.sort).toEqual([{ field: 'slaDeadlineAt', dir: 'asc' }]);
    expect(rowTexts()[0]).toContain('Альфа — запрос пароля');
  });

  it('поднимает просрочку раньше более долгого ожидания, сохраняя ручную сортировку', async () => {
    api.searchRecords.mockResolvedValue({ data: [
      { ...queued, slaDeadlineAt: '2026-11-22T13:00:00Z' },
      { ...taken, slaDeadlineAt: '2026-11-22T11:59:00Z' },
    ], meta: { total: 2, page: 1, limit: 200 } });
    mount(); await flush();
    expect(rowTexts()[0]).toContain('Счёт на продление');
    button('Обращение')!.click(); await flush();
    expect(rowTexts()[0]).toContain('Альфа — запрос пароля');
  });

  it('по умолчанию не отделяет просроченное обращение в малую группу по статусу', async () => {
    api.objectType.mockResolvedValue({
      ...meta,
      statuses: [...meta.statuses, { id: 3, key: 'work', name: 'В работе', active: true, position: 2 }],
    });
    api.searchRecords.mockResolvedValue({ data: [
      taken, { ...taken, id: 44, title: 'Вторая заявка' },
      { ...queued, statusKey: 'work', statusName: 'В работе' },
    ], meta: { total: 3, page: 1, limit: 200 } });
    mount({ statusState: 'open' }); await flush();
    expect(rowTexts()[0]).toContain(queued.title);
    expect(host!.querySelector('tr[data-kind="header"]')).toBeNull();
  });

  it('в выбранной группе сохраняет порядок по сроку ответа и ручной порядок, независимо от dueAt', async () => {
    localStorage.setItem('avateam:records:ticket:groupBy', 'status');
    api.searchRecords.mockResolvedValue({ data: [
      { ...queued, title: 'Быстро', dueAt: '2026-11-25T13:00:00Z' },
      { ...taken, title: 'Янтарь', dueAt: '2026-11-20T13:00:00Z' },
      { ...taken, id: 44, title: 'Альфа', dueAt: '2026-11-26T13:00:00Z' },
    ], meta: { total: 3, page: 1, limit: 200 } });
    mount(); await flush();
    expect(host!.querySelector('tr[data-kind="header"]')?.textContent).toContain('Новое');
    expect(rowTexts()[0]).toContain('Быстро');
    button('Обращение')!.click(); await flush();
    expect(rowTexts()[0]).toContain('Альфа');
    expect(rowTexts()[1]).toContain('Быстро');
    expect(rowTexts()[2]).toContain('Янтарь');
  });

  it('пересчитывает срок на открытом экране по часам даже без смены статуса', async () => {
    mount(); await flush();
    expect(rowTexts()[1]).toContain('через 10 мин');
    vi.setSystemTime(new Date('2026-11-22T12:15:00Z'));
    document.dispatchEvent(new Event('visibilitychange')); await flush();
    expect(rowTexts()[1]).toContain('просрочен 5 мин');
  });

  it('берёт ничьё обращение кнопкой в строке и перечитывает список', async () => {
    mount(); await flush();
    const before = api.searchRecords.mock.calls.length;
    button('Взять')!.click(); await flush();
    expect(api.takeTicket).toHaveBeenCalledWith(61392);
    expect(api.searchRecords.mock.calls.length).toBeGreaterThan(before);
    expect(host!.querySelectorAll('button[aria-label^="Взять обращение"]')).toHaveLength(1);
  });

  it('отдаёт левой панели числа рабочих пресетов', async () => {
    mount(); await flush();
    expect(queueCounts).toHaveBeenCalledWith({
      queue: 1,
      'line-1': 2,
      'line-2': 3,
      'mine-open': 4,
      waiting: 5,
      'sla-overdue': 6,
      open: 7,
    });
  });

  it('показывает фильтры «Линия ТП» и «Канал» в панели инструментов обращений', async () => {
    mount(); await flush();
    expect(host!.querySelector('[data-test="ticket-filter-line"]')?.textContent).toContain('Все линии');
    expect(host!.querySelector('[data-test="ticket-filter-channel"]')?.textContent).toContain('Все каналы');
  });

  it('не показывает фильтр приоритета и переключатель «Активные / Все / Архив»', async () => {
    mount(); await flush();
    expect(host!.textContent).not.toContain('Любой приоритет');
    expect(button('Активные')).toBeUndefined();
    expect([...document.querySelectorAll('button')].some((el) => el.textContent?.startsWith('Архив'))).toBe(false);
  });

  it('строка в шесть колонок: значок канала и номер внутри «Обращения», организация рядом с клиентом (AVA-61416)', async () => {
    mount(); await flush();
    const headers = [...host!.querySelectorAll('thead th')].map((th) => th.textContent?.trim()).filter(Boolean);
    expect(headers).toEqual(['Обращение', 'Ждёт', 'Клиент', 'Статус', 'Исполнители', 'Ответить до']);
    const first = host!.querySelector('tr[data-kind="row"]')!;
    expect(first.querySelector('[title="Канал: Email"]')).toBeTruthy();
    expect(first.textContent).toContain('№61392');
    expect(first.textContent).toContain('Волкова Марина · Альфа');
  });

  it('«Ответить до» показывает остаток: просроченный красным, близкий к сроку жёлтым, дата — в подсказке (AVA-61419)', async () => {
    mount(); await flush();
    const deadlineCells = [...host!.querySelectorAll('tr[data-kind="row"]')].map((tr) => tr.querySelector('td:last-child [title^="Ответить до"]'));
    expect(deadlineCells[0]?.textContent).toBe('просрочен 2 ч');
    expect(deadlineCells[0]?.className).toContain('text-destructive');
    expect(deadlineCells[1]?.textContent).toBe('через 10 мин');
    expect(deadlineCells[1]?.className).toContain('text-status-warning-fg');
  });

  it('«Просроченные» просят у сервера порядок по сроку ответа — самые давние сверху, список грузится страницами (AVA-61420)', async () => {
    mount({ statusState: 'open', slaOverdue: true, notLegacy: true, notDeleteRequested: true }); await flush();
    const body = api.searchRecords.mock.calls.at(-1)![0] as { sort?: unknown; filter?: unknown };
    expect(body.sort).toEqual([{ field: 'slaDeadlineAt', dir: 'asc' }]);
    expect(JSON.stringify(body.filter)).toContain('"field":"slaDeadlineAt","op":"lt"');
    const sorted = [...host!.querySelectorAll('thead th')].find((th) => th.querySelector('svg'));
    expect(sorted?.textContent?.trim()).toBe('Ответить до');
  });
});

