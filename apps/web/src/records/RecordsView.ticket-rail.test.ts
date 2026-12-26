// @vitest-environment happy-dom
// Узкий список рядом с открытым обращением (AVA-61421): видно, сколько ждёт
// клиент и сколько до срока ответа, а соседнее ничьё обращение берётся
// кнопкой, не закрывая открытую карточку.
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
// Широкий экран: карточка открывается рядом со списком, а не поверх него.
vi.mock('../composables/useMediaQuery', async () => {
  const { ref } = await import('vue');
  return { useMediaQuery: () => ref(true) };
});
// Карточка обращения тяжёлая и здесь не нужна — показываем только, какая открыта.
vi.mock('./RecordDetailPanel.vue', async () => {
  const { h } = await import('vue');
  return { __esModule: true, default: { props: ['recordId'], setup: (p: { recordId: number }) => () => h('div', { 'data-testid': 'card' }, `карточка ${p.recordId}`) } };
});

import RecordsView from '../RecordsView.vue';

const NOW = new Date('2026-11-22T12:00:00Z');
const meta = {
  key: 'ticket', name: 'Обращения', fields: [],
  statuses: [{ id: 1, key: 'new', name: 'Новое', color: '#3d85c6', active: true, position: 0 }],
};
const queued = {
  id: 61392, objectTypeKey: 'ticket', title: 'Альфа — запрос пароля', statusKey: 'new', statusName: 'Новое',
  createdAt: '2026-11-22T09:30:00Z', updatedAt: '2026-11-22T09:30:00Z', takenAt: null, takenBy: null, takenByName: null,
  assignees: [], data: { channelKey: 'email' }, clientWaitingSince: null, contactName: 'Волкова Марина', counterpartyName: 'Альфа', counterpartyId: 5,
  dueAt: null, slaDeadlineAt: '2026-11-22T10:00:00Z', slaWarningAt: '2026-11-22T09:45:00Z',
};
const taken = { ...queued, id: 61380, title: 'Счёт на продление', createdAt: '2026-11-22T11:00:00Z', clientWaitingSince: '2026-11-22T11:55:00Z',
  assignees: [{ id: 7, name: 'Анна', role: 'assignee' }], takenAt: '2026-11-22T11:05:00Z', takenBy: 7, takenByName: 'Анна',
  slaDeadlineAt: '2026-11-22T12:10:00Z', slaWarningAt: '2026-11-22T11:55:00Z' };

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { for (let i = 0; i < 8; i += 1) { await Promise.resolve(); await nextTick(); } };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW);
  api.objectType.mockResolvedValue(meta);
  api.searchRecords.mockResolvedValue({ data: [taken, queued], meta: { total: 2, page: 1, limit: 200 } });
  api.recordCounts.mockImplementation(async (body: { buckets: Record<string, unknown> }) => ({ total: 2, counts: Object.fromEntries(Object.keys(body.buckets).map((k) => [k, 1])) }));
  api.takeTicket.mockResolvedValue({ reactionSeconds: 9000, alreadyTaken: false });
  api.teams.mockResolvedValue([]); api.users.mockResolvedValue([]); api.dadataConfigured.mockResolvedValue({ configured: false });
});
afterEach(() => { app?.unmount(); host?.remove(); document.body.innerHTML = ''; vi.clearAllMocks(); vi.useRealTimers(); });

async function openCardOf(title: string): Promise<void> {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(RecordsView, { objectTypeKey: 'ticket', teamId: null, filter: { statusState: 'open', clientWaiting: true } }) });
  app.mount(host); await flush();
  const link = [...host.querySelectorAll<HTMLAnchorElement>('tr[data-kind="row"] a')].find((a) => a.textContent?.includes(title));
  link!.click(); await flush();
  // Карточка подгружается отдельным модулем (defineAsyncComponent) — ждём его.
  await new Promise((resolve) => setTimeout(resolve, 50)); await flush();
}
const railRow = (title: string) => [...host!.querySelectorAll('[data-rail-row]')].find((el) => el.textContent?.includes(title));

describe('узкий список рядом с открытым обращением', () => {
  it('показывает, сколько ждёт клиент и сколько до срока ответа', async () => {
    await openCardOf('Счёт на продление');
    expect(host!.querySelector('[data-testid="card"]')?.textContent).toBe('карточка 61380');
    const row = railRow('Альфа — запрос пароля');
    expect(row?.textContent).toContain('ждёт 2 ч 30 мин');
    expect(row?.querySelector('[title^="Ответить до"]')?.textContent).toBe('просрочен 2 ч');
    expect(railRow('Счёт на продление')?.querySelector('[title^="Ответить до"]')?.textContent).toBe('через 10 мин');
  });

  it('берёт соседнее ничьё обращение кнопкой, не закрывая открытую карточку', async () => {
    await openCardOf('Счёт на продление');
    const take = railRow('Альфа — запрос пароля')!.querySelector<HTMLButtonElement>('button[aria-label="Взять обращение №61392"]');
    expect(take).toBeTruthy();
    expect(take!.parentElement!.closest('button')).toBeNull();
    expect(railRow('Счёт на продление')!.querySelector('button[aria-label^="Взять обращение"]')).toBeNull();
    take!.click(); await flush();
    expect(api.takeTicket).toHaveBeenCalledWith(61392);
    expect(host!.querySelector('[data-testid="card"]')?.textContent).toBe('карточка 61380');
  });
});
