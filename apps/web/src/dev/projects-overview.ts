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
import { daysWord } from './my-work';
import { forecastDay } from './release-list';
import { i18n, intlLocale, t, tp } from '@/i18n';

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
  const progress = byPoints ? t('{v0} из {v1}', { v0: points(s.donePoints), v1: ofPoints(s.points) })
    : s.tasks ? t('{v0} из {v1} {v2}', { v0: s.doneTasks, v1: s.tasks, v2: tp(s.tasks, ['задачи', 'задач', 'задач'], ['task', 'tasks']) }) : t('задач пока нет');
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
  const bad = (text: string, target: StateTarget): void => { danger.push({ tone: 'danger', label: t('отстаёт'), text, target }); };
  const risk = (text: string, target: StateTarget): void => { warning.push({ tone: 'warning', label: t('под риском'), text, target }); };
  const { overdue, open } = p.tasks;
  if (overdue > 0) {
    const many = overdue >= OVERDUE_MANY || (overdue > 1 && overdue >= open * OVERDUE_SHARE);
    (many ? bad : risk)(t('{v0} просрочено', { v0: overdue }), 'tasks');
  }
  if (p.sprint) {
    const pace = sprintPace(p.sprint, now);
    const left = p.sprint.tasks - p.sprint.doneTasks;
    if (pace.lateDays > 0) bad(t('спринт кончился {v0} назад, открыто {v1}', { v0: daysWord(pace.lateDays), v1: left }), 'board');
    else if (pace.lag > SPRINT_LAG) risk(t('спринт отстаёт от графика на {v0}%', { v0: pace.lag }), 'board');
  }
  const release = product?.release;
  if (release?.endsOn && p.release && p.release.total > p.release.closed) {
    const left = p.release.total - p.release.closed;
    const today = todayIso(now);
    if (release.endsOn < today) bad(t('срок релиза прошёл {v0}, осталось {v1}', { v0: shortDay(release.endsOn, now), v1: left }), 'release');
    // Опаздывает весь релиз — об этом говорит карточка продукта. В строке — только те, кто его держит.
    else if (product?.forecast?.p50 && product.forecast.p50 > release.endsOn && p.release.percent < release.percent) {
      risk(t('держит релиз: {v0}% при {v1}% в целом', { v0: p.release.percent, v1: release.percent }), 'release');
    }
  }
  if (p.health?.health === 'off_track') bad(t('так сказано в апдейте'), 'updates');
  if (p.health?.health === 'at_risk') risk(t('так сказано в апдейте'), 'updates');
  return [...danger, ...warning];
}

/** Состояние строки. product — продукт этого проекта из того же ответа. */
export function projectState(p: OverviewProject, product: OverviewProduct | undefined, now: Date = new Date()): ProjectState {
  const [worst, ...rest] = projectReasons(p, product, now);
  if (worst) return { ...worst, rest };
  const calm = (tone: DevTone, label: string, text = '', target: StateTarget = 'overview'): ProjectState => ({ tone, label, text, target, rest: [] });
  if (p.finished) return calm('neutral', t('завершён'));
  if (p.tasks.total === 0) return calm('neutral', t('задач нет'));
  if (p.tasks.open === 0) return calm('neutral', t('всё закрыто'));
  if (p.kind === 'external') return calm('info', t('идёт'));
  if (!p.product) return calm('warning', t('нет продукта'), t('не входит ни в один релиз'), 'assign');
  const compared = [
    ...(p.sprint?.endsOn && p.sprint.tasks > 0 ? [t('спринт')] : []),
    ...(p.release && p.release.total > 0 && product?.release?.endsOn ? [t('релиз')] : []),
  ];
  if (compared.length) return calm('success', t('успеваем'), t('{v0} по графику', { v0: compared.join(t(' и ')) }));
  if (p.health?.health === 'on_track') return calm('success', t('успеваем'), t('так сказано в апдейте'), 'updates');
  return calm('neutral', t('без сроков'), t('нет спринта и релиза со сроком'));
}

export interface ProductState { tone: DevTone; label: string; text: string }
export function productState(p: OverviewProduct, now: Date = new Date()): ProductState {
  const rel = p.release;
  if (!rel) return { tone: 'neutral', label: t('нет релиза'), text: t('Открытого релиза у продукта нет') };
  if (rel.total > 0 && rel.closed >= rel.total) return { tone: 'success', label: t('готов к выпуску'), text: t('Все задачи релиза закрыты') };
  if (!rel.endsOn) return { tone: 'neutral', label: t('срок не задан'), text: t('Без срока не сказать, успеваем ли') };
  if (rel.endsOn < todayIso(now)) return { tone: 'danger', label: t('срок прошёл'), text: t('Релиз ждали {v0}', { v0: shortDay(rel.endsOn, now) }) };
  const { p50 = null, p85 = null } = p.forecast ?? {};
  if (!p50) return { tone: 'neutral', label: t('прогноза нет'), text: forecastGap(p) };
  if (p50 > rel.endsOn) return { tone: 'danger', label: t('под угрозой'), text: t('При нынешнем темпе релиз будет готов {v0}', { v0: forecastDay(p.forecast, now) }) };
  if (!p85 || p85 > rel.endsOn) return { tone: 'warning', label: t('под риском'), text: t('Скорее успеваем, но запаса почти нет') };
  return { tone: 'success', label: t('успеваем'), text: t('Срок выдержим с запасом') };
}

/** Почему прогноза нет — словами. */
export function forecastGap(p: OverviewProduct): string {
  if (!p.release) return '';
  if (p.release.total === 0) return t('В релизе пока нет задач');
  const f = p.forecast;
  if (!f || f.historyWeeks < f.minWeeks) return t('Для прогноза нужно {v0} недель закрытых задач, есть {v1}', { v0: f?.minWeeks ?? 6, v1: f?.historyWeeks ?? 0 });
  return t('За 12 недель ничего не закрыли — темпа нет');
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
  const locale = intlLocale();
  const hay = [p.title, p.product?.title, p.repo, p.taskKey].filter(Boolean).join(' ').toLocaleLowerCase(locale);
  return query.toLocaleLowerCase(locale).split(/\s+/).every((word) => hay.includes(word));
}

export type ProjectsSort = 'tree' | 'state' | 'name' | 'backlog' | 'intake';
export const SORTS: ReadonlyArray<{ value: ProjectsSort; label: string }> = [
  { value: 'tree', label: i18n('По продуктам') },
  { value: 'state', label: i18n('Сначала отстающие') },
  { value: 'name', label: i18n('По названию') },
  { value: 'intake', label: i18n('Больше в разборе') },
  { value: 'backlog', label: i18n('Больше в бэклоге') },
];

/** Отборы живут, пока открыта вкладка: вернулись из проекта «Назад» — список тот же, что оставили. */
export const listFilters = {
  filter: ref<ProjectsFilter>('all'), search: ref(''), status: ref<string | null>(null), withFinished: ref(false), sort: ref<ProjectsSort>('tree'),
};

export interface OverviewRow { project: OverviewProject; state: ProjectState; depth: number; parentTitle: string | null }
export interface OverviewSection { key: 'product' | 'external' | 'unsorted'; title: string | null; rows: OverviewRow[] }

const TONE_ORDER: Readonly<Record<DevTone, number>> = { danger: 0, warning: 1, amber: 1, neutral: 2, info: 3, success: 4 };
const SECTION_TITLE = { product: null, external: i18n('Внешние · ставят версию продукта заказчику'), unsorted: i18n('Без продукта') } as const;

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
  const locale = intlLocale();
  const byName = (a: (typeof rows)[number], b: (typeof rows)[number]): number => a.project.title.localeCompare(b.project.title, locale);
  const byPath = (a: (typeof rows)[number], b: (typeof rows)[number]): number => {
    for (let i = 0; i < Math.max(a.path.length, b.path.length); i += 1) {
      const diff = (a.path[i] ?? '').localeCompare(b.path[i] ?? '', locale) || Number(a.path[i] !== undefined) - Number(b.path[i] !== undefined);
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
    const title = SECTION_TITLE[key];
    return own.length ? [{ key, title: title ? t(title) : null, rows: own }] : [];
  });
}

/** «2 продукта · 5 проектов разработки · 2 внешних · 1 без продукта». */
export function overviewSubtitle(products: number, projects: readonly OverviewProject[]): string {
  const count = (key: 'product' | 'external' | 'unsorted'): number => projects.filter((p) => inGroup(p) === key).length;
  const [inside, external, unsorted] = [count('product'), count('external'), count('unsorted')];
  return [
    products ? `${products} ${tp(products, ['продукт', 'продукта', 'продуктов'], ['product', 'products'])}` : t('продуктов пока нет'),
    inside ? t('{v0} {v1} разработки', { v0: inside, v1: tp(inside, ['проект', 'проекта', 'проектов'], ['project', 'projects']) }) : '',
    external ? `${external} ${tp(external, ['внешний', 'внешних', 'внешних'], ['external', 'external'])}` : '',
    unsorted ? t('{v0} без продукта', { v0: unsorted }) : '',
  ].filter(Boolean).join(' · ');
}
