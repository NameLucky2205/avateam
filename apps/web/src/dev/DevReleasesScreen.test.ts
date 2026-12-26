// @vitest-environment happy-dom
// Экран «Релизы» (GitLab #392): группы списка, «успеваем ли», открытый релиз в адресе и прежние сроки рядом.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { Board } from '../api';
import type { ReleaseListItem } from '../api/dev-product-releases';

const m = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../api', () => ({ api: { devProductReleases: m } }));
const stub = vi.hoisted(() => (name: string) => ({ __esModule: true, default: { props: ['board'], emits: ['open-board', 'changed'],
  render(this: { board?: { name: string }; $emit: (e: string, id?: number) => void }) { return h('button', { 'data-test': name, onClick: () => this.$emit('open-board', 12) }, this.board?.name ?? name); } } }));
vi.mock('./DevReleaseCard.vue', () => stub('card'));
vi.mock('./DevRoadmap.vue', () => stub('timeline'));

import DevReleasesScreen from './DevReleasesScreen.vue';
import { releaseGroups, releaseMeta, releaseOutlook, releasesSummary } from './release-list';

const now = new Date('2026-12-13T12:00:00');
const item = (id: number, over: Partial<ReleaseListItem> = {}): ReleaseListItem => ({
  id, boardId: id + 10, name: `Выпуск ${id}`, version: null, endsOn: '2026-12-30', closedAt: null, productId: 1, productName: 'Портал', total: 21, closed: 13, percent: 61,
  state: 'active', startedAt: '2026-12-01T09:00:00Z', releasedAt: null, ownerName: 'Анна', forecast: { p50: '2026-12-24', p85: '2026-12-29', historyWeeks: 9, minWeeks: 6 }, ...over,
});
const ahead = (id: number, over: Partial<ReleaseListItem> = {}) => item(id, { state: 'planned', startedAt: null, forecast: null, ...over });
const released = (id: number, at: string) => item(id, { state: 'released', closedAt: at, releasedAt: at, forecast: null });

it('успеваем ли — по сроку и прогнозу', () => {
  const label = (over: Partial<ReleaseListItem>) => releaseOutlook(item(1, over), now).label;
  expect(label({})).toBe('успеваем');
  expect(label({ endsOn: '2026-12-26' })).toBe('под риском');
  expect(label({ endsOn: '2026-12-22' })).toBe('под угрозой');
  expect(label({ endsOn: '2026-12-12' })).toBe('срок прошёл');
  expect(label({ endsOn: null })).toBe('срок не задан');
  expect(label({ forecast: null })).toBe('в работе');
  expect(label({ closed: 21 })).toBe('готов к выпуску');
  expect(releaseOutlook(ahead(1), now).label).toBe('планируется');
});
it('группы, сводка и подпись строки', () => {
  const items = [ahead(2, { state: 'draft', total: 0 }), item(1), released(3, '2026-11-14T09:00:00Z'), released(4, '2027-01-03T09:00:00Z')];
  expect(releaseGroups(items).map((g) => [g.title, g.items.map((r) => r.id)])).toEqual([['В работе', [1]], ['Впереди', [2]], ['Выпущены', [4, 3]]]);
  expect(releasesSummary(items)).toBe('1 в работе · 1 впереди · 2 выпущено');
  expect(items.map((r) => releaseMeta(r, now))).toEqual([
    'до 30.12 · задач нет', 'до 30.12 · закрыто 13 из 21 · прогноз 29.12', 'выпущен 14.11 · 21 задача · в срок', 'выпущен 03.01.27 · 21 задача · позже срока на 4 дня',
  ]);
});

const board = (id: number, release: Board['release']): Board =>
  ({ id, projectId: 1, projectName: 'Портал', name: `Доска ${id}`, kind: 'milestones', closedAt: null, endsOn: null, columns: [], release } as unknown as Board);
const boards = [board(11, { id: 1, version: null }), board(12, { id: 2, version: null }), board(19, null)];
const opened = vi.fn();
let app: App | null = null;
let host: HTMLElement;
const flush = async (): Promise<void> => { for (let i = 0; i < 8; i += 1) { await Promise.resolve(); await nextTick(); } };
const $ = (name: string): HTMLElement | null => host.querySelector(`[data-test="${name}"]`);
async function mount(hash: string): Promise<void> {
  history.replaceState(null, '', `/${hash}`);
  host = document.body.appendChild(document.createElement('div'));
  app = createApp({ render: () => h(DevReleasesScreen, { projectId: 1, boards, onOpenBoard: opened }) });
  app.mount(host);
  await flush();
}
beforeEach(() => { vi.clearAllMocks(); m.list.mockResolvedValue({ product: { id: 1, title: 'Портал' }, items: [item(1), ahead(2)], creatable: [{ id: 1, title: 'Портал', gaps: [] }] }); });
afterEach(() => { app?.unmount(); app = null; document.body.replaceChildren(); history.replaceState(null, '', '/'); });

it('без ссылки открыт первый релиз; выбранный остаётся в адресе, обычная доска вех открывается доской', async () => {
  await mount('#view=dev&screen=roadmap');
  expect($('card')?.textContent).toBe('Доска 11');
  $('release-item-12')!.click();
  await flush();
  expect($('card')?.textContent).toBe('Доска 12');
  expect(location.hash).toContain('release=12');
  $('release-back')!.click();
  await flush();
  expect(location.hash).not.toContain('release=');
  $('release-plain-boards')!.querySelector('button')!.click();
  expect(opened).toHaveBeenCalledWith(19);
});
it('сроки и вехи рядом: релиз оттуда открывается карточкой; релизов нет — сроки сразу', async () => {
  await mount('#view=dev&screen=roadmap&releases=timeline');
  $('timeline')!.click();
  await flush();
  expect($('card')?.textContent).toBe('Доска 12');
  expect(opened).not.toHaveBeenCalled();
  app!.unmount();
  m.list.mockResolvedValue({ product: null, items: [], creatable: [] });
  await mount('#view=dev&screen=roadmap');
  expect($('timeline')).not.toBeNull();
  $('releases-view-list')!.click();
  await flush();
  expect($('release-pane')?.textContent).toContain('Проект не входит в продукт');
});
