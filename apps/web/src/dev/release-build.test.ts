// @vitest-environment happy-dom
// Сборка релиза (GitLab #392): объём против ёмкости, группы, шаги и сам экран.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { Board } from '../api';
import type { ReleaseBuild, ReleaseBuildPart, ReleaseCapacity, ReleaseCard, ReleaseTask } from '../api/dev-product-releases';

const m = vi.hoisted(() => ({
  ofBoard: vi.fn(), tasksOf: vi.fn(), buildOf: vi.fn(), suggestions: vi.fn(), setTasks: vi.fn(), save: vi.fn(), start: vi.fn(), create: vi.fn(),
  quickCard: vi.fn(), setEstimate: vi.fn(), page: vi.fn(), ok: vi.fn(), fail: vi.fn(),
}));
vi.mock('../api', () => ({ api: { devProductReleases: m, boards: { quickCard: m.quickCard, setEstimate: m.setEstimate }, saveRecordPage: m.page, users: vi.fn().mockResolvedValue([]) } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: m.ok, error: m.fail } }));

import DevReleaseBuild from './DevReleaseBuild.vue';
import { buildChecks, buildForecast, buildGroups, buildSteps, releaseVolume } from './release-build';

const now = new Date('2026-12-14T12:00:00');
const task = (id: number, over: Partial<ReleaseTask> = {}): ReleaseTask => ({
  id, key: `T-${id}`, title: `Задача ${id}`, projectName: 'Портал', statusKey: 'new', statusName: 'Новая', closed: false, closedAt: null, assignee: null, sprintName: null,
  labels: [], severity: null, component: null, estimate: 5, plannedEstimate: null, returns: 0, planned: false, carriedFrom: null, foundIn: null, addedAt: null, addedBy: null, reason: null, code: null, ...over,
});
const part = (id: number, over: Partial<ReleaseBuildPart> = {}): ReleaseBuildPart => ({ id, milestoneId: null, viaBoard: false, canChange: true, waits: [], ...over });
const capacity = (over: Partial<ReleaseCapacity> = {}): ReleaseCapacity =>
  ({ from: '2026-12-14', after: null, workDays: 20, weeklyTasks: 1.5, weeklyPoints: 6, forecast: null, historyWeeks: 9, minWeeks: 6, ...over });
const build = (over: Partial<ReleaseBuild> = {}): ReleaseBuild => ({ capacity: capacity(), milestones: [], parts: [], ...over });
const volume = (tasks: ReleaseTask[], over: Partial<ReleaseCapacity> = {}, due: string | null = '2027-01-11') => releaseVolume(tasks, capacity(over), due, now);

describe('объём и ёмкость', () => {
  it('в очках, а неоценённая идёт по средней; закрытое места не занимает', () => {
    const v = volume([task(1), task(2), task(3), task(4), task(5, { estimate: null }), task(6, { closed: true, estimate: 40 })]);
    expect(v).toMatchObject({ headline: '25 из 24 очков', over: true, spare: 'сверх ёмкости 1 очко', percent: 100 });
    expect(v.notes[0]).toBe('В объём заложено 5 очков за 1 задачу без оценки — по средней в релизе.');
  });
  it('оценок мало или закрытое не оценено — в задачах', () => {
    expect(volume([task(1), task(2, { estimate: null })])).toMatchObject({ headline: '2 из 6 задач', spare: 'запас 4 задачи', over: false });
    expect(volume([task(1)], { weeklyPoints: null })).toMatchObject({ headline: '1 из 6 задач' });
  });
  it('без срока или истории ёмкости нет, и причина названа', () => {
    expect(volume([task(1)], { workDays: null }, null)).toMatchObject({ headline: '5 очков', percent: null, over: false });
    expect(volume([task(1)], { historyWeeks: 2 }).notes.at(-1)).toContain('нужно 6 недель закрытых задач, есть 2');
  });
  it('прогноз словами', () => {
    const said = (p50: string, p85: string) => buildForecast(capacity({ forecast: { p50, p85, historyWeeks: 9, minWeeks: 6 } }), '2026-12-30', now);
    expect(said('2026-12-22', '2026-12-28')).toEqual({ text: 'Прогноз 28.12, в лучшем случае 22.12 — успеваете', tone: 'ok' });
    expect(said('2026-12-22', '2027-01-04').tone).toBe('warn');
    expect(said('2027-01-02', '2027-01-04').tone).toBe('bad');
  });
});

describe('состав, проверки и шаги', () => {
  const milestones = [{ id: 70, title: 'Вход работает', dueAt: null, closed: false, criterion: null }];
  const tasks = [task(1), task(2, { estimate: null }), task(3, { carriedFrom: { name: '1.3' } }), task(4)];
  const parts = [part(1, { milestoneId: 70, waits: [{ id: 9, key: 'T-9', title: 'Чужая' }] }), part(2), part(3), part(4, { milestoneId: 70 })];
  it('по вехам, перенос и остальное', () => {
    expect(buildGroups(tasks, { milestones, parts }).map((g) => [g.title, g.tasks.map((t) => t.id), g.tag.label])).toEqual([
      ['Веха · Вход работает', [1, 4], 'есть зависимость'], ['Перенесено из 1.3', [3], 'перенос'], ['Без вехи', [2], '1 без оценки'],
    ]);
  });
  it('замечания не мешают, а текущим становится первый незаполненный шаг', () => {
    const checks = buildChecks(tasks, build({ milestones, parts }), volume(tasks));
    expect(checks.map((c) => [c.key, c.state])).toEqual([['capacity', 'ok'], ['milestones', 'ok'], ['estimates', 'note'], ['waits', 'note']]);
    expect(checks[3]!.detail).toBe('T-1 ждёт T-9 «Чужая»');
    const steps = (missing: ReleaseCard['missing']) => buildSteps({ missing, version: '1.4', endsOn: '2026-12-30' }, tasks, milestones, checks, volume(tasks), now).map((s) => s.tag.label);
    // Число в шаге сходится с заголовком состава: 20 + 5 = 25.
    const more = [...tasks, task(5)];
    expect(volume(more).headline).toBe('25 из 24 очков');
    expect(buildSteps({ missing: [], version: '1.4', endsOn: null }, more, milestones, checks, volume(more), now)[2]!.detail).toBe('5 задач · 20 + 5 без оценки');
    expect(steps([])).toEqual(['готово', 'готово', 'готово', 'готово', 'внимание']);
    expect(steps([{ key: 'why', text: '«Зачем»' }, { key: 'owner', text: 'ответственный' }])).toEqual(['сейчас', 'впереди', 'готово', 'готово', 'рано']);
  });
});

describe('экран сборки', () => {
  const card = (over: Partial<ReleaseCard> = {}): ReleaseCard => ({
    id: 3, boardId: 10, name: 'Осенний выпуск', version: '1.4', endsOn: '2027-01-11', closedAt: null, productId: 1, productName: 'Портал', total: 2, closed: 0, percent: 0, projects: [],
    state: 'planned', why: 'Вход', audience: 'Всем', success: 'Меньше обращений', owner: { id: 7, name: 'Анна', active: true }, startedAt: null, releasedAt: null, missing: [], changes: null, forecast: null, canRun: true, ...over,
  });
  const board = { id: 10, name: 'Осенний выпуск', closedAt: null, columns: [{ id: 100 }], release: { id: 3, version: '1.4' } } as unknown as Board;
  const on = { changed: vi.fn(), started: vi.fn() };
  let app: App | null = null;
  let host: HTMLElement;
  const $ = <T extends HTMLElement = HTMLElement>(name: string): T | null => host.querySelector<T>(`[data-test="${name}"]`);
  const flush = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) { await Promise.resolve(); await nextTick(); } };
  const fill = (name: string, value: string): void => { const el = $<HTMLInputElement>(name)!; el.value = value; el.dispatchEvent(new Event('input')); };
  async function mount(): Promise<void> {
    host = document.body.appendChild(document.createElement('div'));
    app = createApp({ render: () => h(DevReleaseBuild, { board, onChanged: on.changed, onStarted: on.started }) });
    app.mount(host);
    await flush();
  }
  beforeEach(() => {
    vi.clearAllMocks();
    for (const f of [m.setTasks, m.save, m.start, m.setEstimate, m.page]) f.mockResolvedValue({});
    m.quickCard.mockResolvedValue({ recordId: 55 });
    m.ofBoard.mockResolvedValue({ release: card() });
    m.tasksOf.mockResolvedValue({ tasks: [task(1), task(2, { estimate: null })], gone: [] });
    m.buildOf.mockResolvedValue({ build: build({ parts: [part(1), part(2, { viaBoard: true })] }) });
    m.suggestions.mockResolvedValue({ total: 1, ready: 1, items: [{ id: 5, key: 'T-5', title: 'Готовая', projectName: 'Портал', estimate: 3, lacks: [] }] });
  });
  afterEach(() => { app?.unmount(); app = null; document.body.replaceChildren(); });

  it('состав: добавить из бэклога, оценить, убрать — но не то, что стоит на доске', async () => {
    await mount();
    $('release-suggest-5')!.querySelector<HTMLButtonElement>('button:last-child')!.click();
    await flush();
    expect(m.setTasks).toHaveBeenLastCalledWith([5], 3, { fromCard: true });
    $('build-group-rest')!.querySelector('button')!.click();
    await flush();
    fill('release-estimate-2', '2,5');
    $('release-estimate-2')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    expect(m.setEstimate).toHaveBeenCalledExactlyOnceWith(2, 2.5);
    expect($('build-remove-2')).toBeNull();
    $('build-remove-1')!.click();
    await flush();
    expect(m.setTasks).toHaveBeenLastCalledWith([1], null);
    expect(on.changed).toHaveBeenCalledTimes(3);
  });
  it('веха встаёт на доску релиза, критерий — в её описание и без разметки', async () => {
    await mount();
    $('build-add-milestone')!.click();
    await flush();
    fill('build-milestone-title', 'Вход на тесте');
    fill('build-milestone-criterion', 'a < b');
    $('build-milestone-form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(m.quickCard).toHaveBeenCalledExactlyOnceWith({ columnId: 100, title: 'Вход на тесте', dueAt: null });
    expect(m.page).toHaveBeenCalledWith(55, '<p>a &lt; b</p>');
  });
  it('запуск с замечаниями — один запрос; запущенный релиз сборку не показывает', async () => {
    await mount();
    $('release-start-confirm')!.click();
    $('release-start-confirm')!.click();
    await flush();
    expect(m.start).toHaveBeenCalledExactlyOnceWith(10);
    expect(on.started).toHaveBeenCalledTimes(1);
    app!.unmount();
    m.ofBoard.mockResolvedValue({ release: card({ state: 'active', startedAt: '2026-12-01T09:00:00Z' }) });
    await mount();
    expect(on.started).toHaveBeenCalledTimes(2);
  });
  it('чужой релиз: видно всё, менять паспорт и запускать нельзя', async () => {
    m.ofBoard.mockResolvedValue({ release: card({ canRun: false }) });
    await mount();
    for (const name of ['build-edit-business', 'build-edit-terms', 'build-to-start', 'release-start-confirm']) expect($(name)).toBeNull();
    expect($('build-capacity')?.textContent).toContain('из');
  });
});
