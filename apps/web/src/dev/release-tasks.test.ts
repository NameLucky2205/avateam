// @vitest-environment happy-dom
// Карточка релиза (GitLab #392): группы, ход, прогноз, изменения и кто видит «Закрыть релиз».
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { ReleaseCard, ReleaseTask, ReleaseTasks } from '../api/dev-product-releases';

const m = vi.hoisted(() => ({ ofBoard: vi.fn(), tasksOf: vi.fn() }));
vi.mock('../api', () => ({ api: { devProductReleases: m, users: vi.fn().mockResolvedValue([]) } }));

import DevReleaseCard from './DevReleaseCard.vue';
import { changeItems, changeLines, filterChips, groupOf, groupReleaseTasks, releaseProgress, releaseStages, sizeText, taskStatus } from './release-tasks';

const now = new Date('2026-12-13T12:00:00');
const task = (id: number, over: Partial<ReleaseTask> = {}): ReleaseTask => ({
  id, key: `T-${id}`, title: `Задача ${id}`, projectName: 'Портал', statusKey: 'new', statusName: 'Новая', closed: false, closedAt: null, assignee: null,
  sprintName: null, labels: [], severity: null, component: null, estimate: null, plannedEstimate: null, returns: 0, planned: true, carriedFrom: null,
  foundIn: null, addedAt: null, addedBy: null, reason: null, code: null, ...over,
});
const done = (id: number, over: Partial<ReleaseTask> = {}): ReleaseTask =>
  task(id, { closed: true, closedAt: '2026-12-10T09:00:00.000Z', statusKey: 'done', statusName: 'Готово', ...over });
const card = (over: Partial<ReleaseCard> = {}): ReleaseCard => ({
  id: 3, boardId: 10, name: 'Осенний', version: '1.4', endsOn: '2026-12-30', closedAt: null, productId: 1, productName: 'Портал', total: 4, closed: 1, percent: 25, projects: [],
  state: 'active', why: 'Вход', audience: 'Все', success: 'Тише', owner: null, startedAt: '2026-12-03T09:00:00.000Z', releasedAt: null, missing: [], changes: null, forecast: null, canRun: true, ...over,
});

it('группа: перенос важнее плана, баг после старта — «найдено в релизе», до запуска всё — состав', () => {
  expect(groupOf(task(1, { carriedFrom: { name: '1.3' } }), true)).toBe('carried');
  expect(groupOf(task(1, { planned: false }), true)).toBe('extra');
  expect(groupOf(task(1, { planned: false, labels: ['bug'] }), true)).toBe('found');
  expect(groupOf(task(1, { planned: false, foundIn: '1.3' }), true)).toBe('found');
  expect(groupOf(task(1, { planned: false, labels: ['bug'] }), false)).toBe('plan');
  const [plan] = groupReleaseTasks([done(1), task(2), task(3, { returns: 1 })], true);
  expect(plan).toMatchObject({ title: 'По плану', summary: '3 задачи · 1 закрыта' });
  expect(plan!.tasks.map((t) => t.id)).toEqual([3, 2, 1]);
  expect(filterChips([task(1), task(2, { returns: 2 })], true).map((c) => [c.key, c.count])).toEqual([['all', 2], ['returns', 1]]);
});

it('ход — в задачах, пока оценено мало; в очках — когда оценено почти всё', () => {
  const some: ReleaseTasks = { tasks: [done(1, { estimate: 8 }), task(2), task(3), task(4)], gone: [] };
  expect(releaseProgress(card(), some, now)).toMatchObject({ headline: 'закрыто 1 из 4 задач · 25%', percent: 25, time: 'прошло 10 дней из 27 · до срока 17 дней' });
  const all: ReleaseTasks = { tasks: [done(1, { estimate: 8 }), task(2, { estimate: 2 })], gone: [] };
  expect(releaseProgress(card(), all, now).headline).toBe('сделано 8 из 10 очков · 80%');
  expect(releaseProgress(card(), { tasks: [], gone: [] }, now).headline).toBe('задач пока нет');
});

it('прогноз — с сервера: дата, запас, опоздание и почему его нет', () => {
  const tile = (over: Partial<ReleaseCard>, tasks = [done(1), task(2)]) => releaseProgress(card(over), { tasks, gone: [] }, now).tiles.find((t) => t.key === 'forecast');
  const forecast = { p50: '2026-12-24', p85: '2026-12-29', historyWeeks: 9, minWeeks: 6 };
  expect(tile({ forecast })).toMatchObject({ value: '29.12', tone: 'ok', label: 'прогноз · в лучшем случае 24.12' });
  expect(tile({ forecast, endsOn: '2026-12-26' })).toMatchObject({ tone: 'warn', label: 'прогноз · позже срока на 3 дня · в лучшем случае 24.12' });
  expect(tile({ forecast, endsOn: '2026-12-22' })).toMatchObject({ tone: 'warn', label: 'прогноз · позже срока на 7 дней · в лучшем случае 24.12' });
  expect(tile({ forecast: { ...forecast, p50: null, p85: null, historyWeeks: 2 } })).toMatchObject({ value: '—', label: 'для прогноза нужно 6 недель закрытых задач, есть 2' });
  expect(tile({ forecast }, [done(1)])).toMatchObject({ value: '—', label: 'всё закрыто, можно выпускать' });
});

it('изменения: причина, «причина не указана» и куда ушло', () => {
  const data: ReleaseTasks = {
    tasks: [task(1), task(2, { planned: false, reason: 'Срочно', addedAt: '2026-12-05T09:00:00Z', addedBy: 'Анна' }), task(3, { planned: false })],
    gone: [{ id: 4, key: 'T-4', title: 'Ушла', plannedEstimate: null, goneAt: '2026-12-06T09:00:00Z', why: 'moved', movedTo: '1.5' }],
  };
  expect(changeLines(data).map((l) => [l.sign, l.text, l.detail])).toEqual([
    ['+', '2 задачи вне плана', 'Срочно; причина не указана'], ['−', '1 задача перенесена в 1.5', ''],
  ]);
  expect(sizeText(data)).toBe('было 2 задачи · стало 3');
  expect(changeItems(data).map((i) => [i.id, i.detail])).toEqual([[4, 'перенесена в 1.5'], [2, 'Срочно · Анна'], [3, 'причина не указана']]);
});

it('выкладка и статус строки', () => {
  const code = (live: boolean, reached: string | null) => ({ stage: 'Прод', live, reached, since: live ? '2026-12-11T09:00:00Z' : null });
  expect(releaseStages([task(1, { code: code(true, null) }), task(2, { code: code(false, 'Тест') }), task(3)]).map((s) => [s.name, s.text])).toEqual([
    ['Тест', '1 задача'], ['Прод', '1 из 2 задач'],
  ]);
  expect(releaseStages([task(1)])).toEqual([]);
  expect(taskStatus(task(1, { statusKey: 'review', statusName: 'На проверке', returns: 2 }))).toEqual({ label: 'На проверке · возврат 2', tone: 'warning' });
});

let app: App | null = null;
afterEach(() => { app?.unmount(); document.body.replaceChildren(); });
it.each([
  ['ответственный, релиз идёт', card(), true], ['без права', card({ canRun: false }), false], ['не запущен', card({ state: 'planned', startedAt: null }), false],
] as const)('«Закрыть релиз»: %s', async (_name, release, shown) => {
  m.ofBoard.mockResolvedValue({ release });
  m.tasksOf.mockResolvedValue({ tasks: [task(5)], gone: [] });
  const opened = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  const board = { id: 10, projectId: 1, name: 'Осенний', kind: 'milestones', closedAt: null, canManage: false, projectIsProduct: true, release: { id: 3, version: '1.4' }, columns: [] };
  app = createApp({ render: () => h(DevReleaseCard, { board: board as never, cards: [], onOpenRecord: opened }) });
  app.mount(host);
  for (let i = 0; i < 10; i += 1) { await Promise.resolve(); await nextTick(); }
  expect(host.querySelector('[data-test="release-close"]') !== null).toBe(shown);
  host.querySelector<HTMLElement>('[data-test="release-open-5"]')!.click();
  expect(opened).toHaveBeenCalledWith(5);
});
