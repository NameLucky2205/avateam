/**
 * Экран «Проекты» (GitLab #389): состояние словами с причиной, отборы и порядок строк.
 * Чистые правила — проверяются projects-overview.test.ts.
 *
 * Состояние никто не выставляет руками: его называют данные. Причин может быть
 * несколько — в метке худшая, остальные в подсказке. Нечего сравнивать — так и
 * говорим, а не рисуем «успеваем».
 */
import { ref } from 'vue';
import type { OverviewProduct, OverviewProject, OverviewSprint } from '../api/dev-projects';
import { ddmm, ofPoints, points } from './backlog-rows';
import { compactDayWithYear, localDateInput } from './dev-dates';
import type { DevTone } from './dev-tones';
import { plural } from './intake-rows';
import { daysWord } from './my-work';
import { forecastDay } from './release-list';

/** Куда ведёт причина: туда, где её исправляют. */
export type StateTarget = 'overview' | 'board' | 'release' | 'tasks' | 'updates' | 'assign';
export interface StateReason { tone: DevTone; label: string; text: string; target: StateTarget }
export interface ProjectState extends StateReason { rest: StateReason[] }

/** С какого числа просрочка — уже отставание, а не случайность. */
const OVERDUE_MANY = 5;
const OVERDUE_SHARE = 0.1;
/** На сколько процентов спринт может отставать от календаря без пометки. */
const SPRINT_LAG = 25;

const DAY = 86_400_000;
const dayMs = (iso: string): number => Date.parse(`${iso}T00:00:00Z`);
export const todayIso = (now: Date): string => localDateInput(now.toISOString());
/** «30.01», а в другом году — «30.01.27»: иначе не понять, какой январь. */
export const shortDay = (iso: string, now: Date = new Date()): string =>
  (localDateInput(iso).slice(0, 4) === todayIso(now).slice(0, 4) ? ddmm(iso) : compactDayWithYear(iso));
const daysBetween = (from: string, to: string): number => Math.round((dayMs(to) - dayMs(from)) / DAY);

const percentOf = (done: number, total: number): number => (total > 0 ? Math.floor((100 * done) / total) : 0);

export interface SprintPace { percent: number; text: string; tone: DevTone; lag: number; lateDays: number }
/** Ход спринта: в очках, а без оценок — в задачах. */
export function sprintPace(s: OverviewSprint, now: Date = new Date()): SprintPace {
  const byPoints = s.points > 0;
  const percent = byPoints ? percentOf(s.donePoints, s.points) : percentOf(s.doneTasks, s.tasks);
  const progress = byPoints ? `${points(s.donePoints)} из ${ofPoints(s.points)}`
    : s.tasks ? `${s.doneTasks} из ${s.tasks} ${plural(s.tasks, 'задачи', 'задач', 'задач')}` : 'задач пока нет';
  const today = todayIso(now);
  const open = s.tasks > s.doneTasks;
  const lateDays = s.endsOn && open && today > s.endsOn ? daysBetween(s.endsOn, today) : 0;
  let lag = 0;
  if (s.startsOn && s.endsOn && s.endsOn > s.startsOn && s.tasks > 0) {
    const elapsed = Math.min(100, Math.max(0, (100 * daysBetween(s.startsOn, today)) / daysBetween(s.startsOn, s.endsOn)));
    lag = Math.max(0, Math.round(elapsed - percent));
  }
  return {
    percent, lag, lateDays, tone: lateDays > 0 ? 'danger' : lag > SPRINT_LAG ? 'warning' : 'success',
    text: `${s.name.replace(/^спринт\s+(?=\S{1,6}$)/i, '')} · ${progress}`,
  };
}

/** Все причины, от худшей. */
function projectReasons(p: OverviewProject, product: OverviewProduct | undefined, now: Date): StateReason[] {
  const danger: StateReason[] = [];
  const warning: StateReason[] = [];
  const bad = (text: string, target: StateTarget): void => { danger.push({ tone: 'danger', label: 'отстаёт', text, target }); };
  const risk = (text: string, target: StateTarget): void => { warning.push({ tone: 'warning', label: 'под риском', text, target }); };
  const { overdue, open } = p.tasks;
  if (overdue > 0) {
    const many = overdue >= OVERDUE_MANY || (overdue > 1 && overdue >= open * OVERDUE_SHARE);
    (many ? bad : risk)(`${overdue} просрочено`, 'tasks');
  }
  if (p.sprint) {
    const pace = sprintPace(p.sprint, now);
    const left = p.sprint.tasks - p.sprint.doneTasks;
    if (pace.lateDays > 0) bad(`спринт кончился ${daysWord(pace.lateDays)} назад, открыто ${left}`, 'board');
    else if (pace.lag > SPRINT_LAG) risk(`спринт отстаёт от графика на ${pace.lag}%`, 'board');
  }
  const release = product?.release;
  if (release?.endsOn && p.release && p.release.total > p.release.closed) {
    const left = p.release.total - p.release.closed;
    const today = todayIso(now);
    if (release.endsOn < today) bad(`срок релиза прошёл ${shortDay(release.endsOn, now)}, осталось ${left}`, 'release');
    // Опаздывает весь релиз — об этом говорит карточка продукта. В строке — только те, кто его держит.
    else if (product?.forecast?.p50 && product.forecast.p50 > release.endsOn && p.release.percent < release.percent) {
      risk(`держит релиз: ${p.release.percent}% при ${release.percent}% в целом`, 'release');
    }
  }
  if (p.health?.health === 'off_track') bad('так сказано в апдейте', 'updates');
  if (p.health?.health === 'at_risk') risk('так сказано в апдейте', 'updates');
  return [...danger, ...warning];
}

/** Состояние строки. product — продукт этого проекта из того же ответа. */
export function projectState(p: OverviewProject, product: OverviewProduct | undefined, now: Date = new Date()): ProjectState {
  const [worst, ...rest] = projectReasons(p, product, now);
  if (worst) return { ...worst, rest };
  const calm = (tone: DevTone, label: string, text = '', target: StateTarget = 'overview'): ProjectState => ({ tone, label, text, target, rest: [] });
  if (p.finished) return calm('neutral', 'завершён');
  if (p.tasks.total === 0) return calm('neutral', 'задач нет');
  if (p.tasks.open === 0) return calm('neutral', 'всё закрыто');
  if (p.kind === 'external') return calm('info', 'идёт');
  if (!p.product) return calm('warning', 'нет продукта', 'не входит ни в один релиз', 'assign');
  const compared = [
    ...(p.sprint?.endsOn && p.sprint.tasks > 0 ? ['спринт'] : []),
    ...(p.release && p.release.total > 0 && product?.release?.endsOn ? ['релиз'] : []),
  ];
  if (compared.length) return calm('success', 'успеваем', `${compared.join(' и ')} по графику`);
  if (p.health?.health === 'on_track') return calm('success', 'успеваем', 'так сказано в апдейте', 'updates');
  return calm('neutral', 'без сроков', 'нет спринта и релиза со сроком');
}

export interface ProductState { tone: DevTone; label: string; text: string }
export function productState(p: OverviewProduct, now: Date = new Date()): ProductState {
  const rel = p.release;
  if (!rel) return { tone: 'neutral', label: 'нет релиза', text: 'Открытого релиза у продукта нет' };
  if (rel.total > 0 && rel.closed >= rel.total) return { tone: 'success', label: 'готов к выпуску', text: 'Все задачи релиза закрыты' };
  if (!rel.endsOn) return { tone: 'neutral', label: 'срок не задан', text: 'Без срока не сказать, успеваем ли' };
  if (rel.endsOn < todayIso(now)) return { tone: 'danger', label: 'срок прошёл', text: `Релиз ждали ${shortDay(rel.endsOn, now)}` };
  const { p50 = null, p85 = null } = p.forecast ?? {};
  if (!p50) return { tone: 'neutral', label: 'прогноза нет', text: forecastGap(p) };
  if (p50 > rel.endsOn) return { tone: 'danger', label: 'под угрозой', text: `При нынешнем темпе релиз будет готов ${forecastDay(p.forecast, now)}` };
  if (!p85 || p85 > rel.endsOn) return { tone: 'warning', label: 'под риском', text: 'Скорее успеваем, но запаса почти нет' };
  return { tone: 'success', label: 'успеваем', text: 'Срок выдержим с запасом' };
}

/** Почему прогноза нет — словами. */
export function forecastGap(p: OverviewProduct): string {
  if (!p.release) return '';
  if (p.release.total === 0) return 'В релизе пока нет задач';
  const f = p.forecast;
  if (!f || f.historyWeeks < f.minWeeks) return `Для прогноза нужно ${f?.minWeeks ?? 6} недель закрытых задач, есть ${f?.historyWeeks ?? 0}`;
  return 'За 12 недель ничего не закрыли — темпа нет';
}

export type ProjectsFilter = 'all' | 'mine' | 'external' | 'unsorted' | 'fav';
export const inGroup = (p: OverviewProject): 'product' | 'external' | 'unsorted' =>
  (p.kind === 'external' ? 'external' : p.product ? 'product' : 'unsorted');

export function matchesFilter(p: OverviewProject, filter: ProjectsFilter, fav: ReadonlySet<number>): boolean {
  if (filter === 'mine') return p.mine;
  if (filter === 'fav') return fav.has(p.id);
  return filter === 'all' || inGroup(p) === filter;
}

/** Название, продукт, репозиторий и ключ задач; слова — в любом порядке. */
export function matchesSearch(p: OverviewProject, query: string): boolean {
  const hay = [p.title, p.product?.title, p.repo, p.taskKey].filter(Boolean).join(' ').toLocaleLowerCase('ru');
  return query.toLocaleLowerCase('ru').split(/\s+/).every((word) => hay.includes(word));
}

export type ProjectsSort = 'tree' | 'state' | 'name' | 'backlog' | 'intake';
export const SORTS: ReadonlyArray<{ value: ProjectsSort; label: string }> = [
  { value: 'tree', label: 'По продуктам' },
  { value: 'state', label: 'Сначала отстающие' },
  { value: 'name', label: 'По названию' },
  { value: 'intake', label: 'Больше в разборе' },
  { value: 'backlog', label: 'Больше в бэклоге' },
];

/** Отборы живут, пока открыта вкладка: вернулись из проекта «Назад» — список тот же, что оставили. */
export const listFilters = {
  filter: ref<ProjectsFilter>('all'), search: ref(''), status: ref<string | null>(null), withFinished: ref(false), sort: ref<ProjectsSort>('tree'),
};

export interface OverviewRow { project: OverviewProject; state: ProjectState; depth: number; parentTitle: string | null }
export interface OverviewSection { key: 'product' | 'external' | 'unsorted'; title: string | null; rows: OverviewRow[] }

const TONE_ORDER: Readonly<Record<DevTone, number>> = { danger: 0, warning: 1, amber: 1, neutral: 2, info: 3, success: 4 };
const SECTION_TITLE = { product: null, external: 'Внешние · ставят версию продукта заказчику', unsorted: 'Без продукта' } as const;

/**
 * Строки по группам: проекты продуктов, внешние, без продукта. Порядок «По продуктам» —
 * сам продукт, под ним всё, что входит, на любую глубину.
 */
export function overviewSections(
  all: readonly OverviewProject[], shown: readonly OverviewProject[], products: readonly OverviewProduct[], sort: ProjectsSort, now: Date = new Date(),
): OverviewSection[] {
  const byId = new Map(all.map((p) => [p.id, p]));
  const productOf = new Map(products.map((p) => [p.id, p]));
  const chain = (p: OverviewProject): OverviewProject[] => {
    const out = [p];
    for (let cur = p; cur.parentId !== null && out.length < 50;) {
      const parent = byId.get(cur.parentId);
      if (!parent || out.includes(parent)) break;
      out.unshift(parent);
      cur = parent;
    }
    return out;
  };
  const rows = shown.map((project) => {
    const path = chain(project);
    return {
      project, state: projectState(project, project.product ? productOf.get(project.product.id) : undefined, now), depth: path.length - 1,
      parentTitle: project.parentId === null ? null : byId.get(project.parentId)?.title ?? null,
      path: [project.product?.title ?? path[0]!.title, ...path.map((x) => (x.isProductRoot ? '' : x.title))],
    };
  });
  const byName = (a: (typeof rows)[number], b: (typeof rows)[number]): number => a.project.title.localeCompare(b.project.title, 'ru');
  const byPath = (a: (typeof rows)[number], b: (typeof rows)[number]): number => {
    for (let i = 0; i < Math.max(a.path.length, b.path.length); i += 1) {
      const diff = (a.path[i] ?? '').localeCompare(b.path[i] ?? '', 'ru') || Number(a.path[i] !== undefined) - Number(b.path[i] !== undefined);
      if (diff) return diff;
    }
    return byName(a, b);
  };
  const compare = {
    tree: byPath, name: byName,
    state: (a: (typeof rows)[number], b: (typeof rows)[number]) => TONE_ORDER[a.state.tone] - TONE_ORDER[b.state.tone]
      || b.project.tasks.overdue - a.project.tasks.overdue || byName(a, b),
    intake: (a: (typeof rows)[number], b: (typeof rows)[number]) => b.project.intake - a.project.intake || byName(a, b),
    backlog: (a: (typeof rows)[number], b: (typeof rows)[number]) => b.project.backlog - a.project.backlog || byName(a, b),
  }[sort];
  rows.sort(compare);
  return (['product', 'external', 'unsorted'] as const).flatMap((key) => {
    const own = rows.filter((r) => inGroup(r.project) === key).map(({ path: _path, ...row }) => row);
    return own.length ? [{ key, title: SECTION_TITLE[key], rows: own }] : [];
  });
}

/** «2 продукта · 5 проектов разработки · 2 внешних · 1 без продукта». */
export function overviewSubtitle(products: number, projects: readonly OverviewProject[]): string {
  const count = (key: 'product' | 'external' | 'unsorted'): number => projects.filter((p) => inGroup(p) === key).length;
  const [inside, external, unsorted] = [count('product'), count('external'), count('unsorted')];
  return [
    products ? `${products} ${plural(products, 'продукт', 'продукта', 'продуктов')}` : 'продуктов пока нет',
    inside ? `${inside} ${plural(inside, 'проект', 'проекта', 'проектов')} разработки` : '',
    external ? `${external} ${plural(external, 'внешний', 'внешних', 'внешних')}` : '',
    unsorted ? `${unsorted} без продукта` : '',
  ].filter(Boolean).join(' · ');
}
