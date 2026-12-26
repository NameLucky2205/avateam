// Состояние проекта словами: причина та, что в данных, и худшая — первой (GitLab #389).
import { describe, expect, it } from 'vitest';
import type { OverviewProduct, OverviewProject } from '../api/dev-projects';
import { matchesSearch, overviewSections, productState, projectState, sprintPace } from './projects-overview';

const NOW = new Date('2026-12-14T12:00:00');
const project = (over: Partial<OverviewProject> = {}): OverviewProject => ({
  id: 3, title: 'Платформа', status: 'В работе', finished: false, kind: 'internal', codeMode: 'gitlab', taskKey: null, logoUrl: null, parentId: 1, isProductRoot: false,
  product: { id: 1, title: 'Продукт' }, repo: 'a/b', repos: 1, hasOwner: true, people: 2, agents: 0, mine: false,
  tasks: { total: 100, open: 60, overdue: 0, unsorted: 0 }, intake: 0, backlog: 0, sprint: null, activeSprints: 0, flow: null, release: null, health: null, ...over,
});
const product = (over: Partial<OverviewProduct> = {}): OverviewProduct => ({
  id: 1, title: 'Продукт', logoUrl: null, hasOwner: true, projects: 2, schemeProjectId: 1, prod: null, test: null, openReleases: 1,
  release: { id: 5, boardId: 50, name: 'Осень', version: '1.4', endsOn: '2026-12-20', total: 10, closed: 5, percent: 50 },
  forecast: { p50: '2026-12-18', p85: '2026-12-19', historyWeeks: 12, minWeeks: 6 }, ...over,
});
const share = (closed: number, total: number) => ({ boardId: 50, name: 'Осень', version: '1.4', closed, total, percent: Math.floor((100 * closed) / total) });
const sprint = (over = {}) => ({ name: 'Спринт 24', boardId: 11, startsOn: '2026-12-07', endsOn: '2026-12-21', tasks: 10, doneTasks: 5, points: 0, donePoints: 0, ...over });

describe('состояние проекта', () => {
  it('просрочка: много — отстаёт, одна — под риском', () => {
    expect(projectState(project({ tasks: { total: 100, open: 60, overdue: 12, unsorted: 0 } }), product(), NOW)).toMatchObject({ tone: 'danger', label: 'отстаёт', text: '12 просрочено' });
    expect(projectState(project({ tasks: { total: 100, open: 60, overdue: 1, unsorted: 0 } }), product(), NOW)).toMatchObject({ tone: 'warning', label: 'под риском' });
  });

  it('несколько причин: худшая в метке, остальные рядом', () => {
    const state = projectState(project({ sprint: sprint({ endsOn: '2026-12-11' }), health: { health: 'at_risk', summary: null, updatedAt: null, updateOverdue: false, dueShiftsCount: 0 } }), product(), NOW);
    expect(state).toMatchObject({ tone: 'danger', text: 'спринт кончился 3 дня назад, открыто 5', target: 'board' });
    expect(state.rest.map((r) => r.target)).toEqual(['updates']);
  });

  it('релиз опаздывает: помечен тот, кто его держит, а не все подряд', () => {
    const late = product({ forecast: { p50: '2026-12-28', p85: '2027-01-10', historyWeeks: 12, minWeeks: 6 } });
    expect(projectState(project({ release: share(1, 10) }), late, NOW)).toMatchObject({ label: 'под риском', text: 'держит релиз: 10% при 50% в целом' });
    expect(projectState(project({ release: share(8, 10) }), late, NOW)).toMatchObject({ label: 'успеваем' });
  });

  it('сравнивать не с чем — «без сроков», а не «успеваем»; без продукта и внешний названы прямо', () => {
    expect(projectState(project(), product({ release: null }), NOW).label).toBe('без сроков');
    expect(projectState(project({ product: null }), undefined, NOW)).toMatchObject({ label: 'нет продукта', target: 'assign' });
    expect(projectState(project({ product: null, kind: 'external' }), undefined, NOW).label).toBe('идёт');
  });
});

it('ход спринта — в очках, без оценок — в задачах; отставание считается от календаря', () => {
  expect(sprintPace(sprint({ points: 38, donePoints: 21 }), NOW)).toMatchObject({ text: '24 · 21 из 38 очков', percent: 55, tone: 'success' });
  expect(sprintPace(sprint({ doneTasks: 1 }), NOW)).toMatchObject({ text: '24 · 1 из 10 задач', lag: 40, tone: 'warning' });
});

it('продукт: прогноз позже срока — под угрозой, мало истории — прогноза нет, и сказано почему', () => {
  expect(productState(product(), NOW).label).toBe('успеваем');
  expect(productState(product({ forecast: { p50: '2026-12-28', p85: null, historyWeeks: 12, minWeeks: 6 } }), NOW).label).toBe('под угрозой');
  expect(productState(product({ forecast: { p50: null, p85: null, historyWeeks: 2, minWeeks: 6 } }), NOW)).toEqual({ tone: 'neutral', label: 'прогноза нет', text: 'Для прогноза нужно 6 недель закрытых задач, есть 2' });
  expect(productState(product({ release: null }), NOW).label).toBe('нет релиза');
});

it('группы: сам продукт, под ним вложенные; внешние и без продукта — отдельно', () => {
  const all = [
    project({ id: 9, title: 'Инструменты', parentId: null, product: null }), project({ id: 8, title: 'Пилот', parentId: null, product: null, kind: 'external' }),
    project({ id: 4, title: 'Агент', parentId: 3 }), project({ id: 3, title: 'Сервер' }), project({ id: 2, title: 'Веб' }), project({ id: 1, title: 'Продукт', parentId: null, isProductRoot: true }),
  ];
  const sections = overviewSections(all, all, [product()], 'tree', NOW);
  expect(sections.map((s) => [s.key, s.rows.map((r) => r.project.title)])).toEqual([
    ['product', ['Продукт', 'Веб', 'Сервер', 'Агент']], ['external', ['Пилот']], ['unsorted', ['Инструменты']],
  ]);
  expect(sections[0]!.rows.at(-1)).toMatchObject({ depth: 2, parentTitle: 'Сервер' });
  expect(matchesSearch(all[2]!, 'продукт агент')).toBe(true);
});
