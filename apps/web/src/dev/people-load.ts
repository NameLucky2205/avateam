// Счёт экрана «Люди и загрузка» (GitLab #395): кто сколько взял в идущие спринты,
// сколько может и что с этим сделать. Чистые функции; факты даёт сервер.
//
// Единица одна на весь экран — иначе по людям ничего не сложить:
//   • очки — когда у каждого спринта есть оценки и ёмкость. Личной ёмкости в очках
//     в ERP нет, поэтому ёмкость спринта делится между его людьми по их рабочему
//     времени: недельная норма минус дежурства и отпуск в дни спринта, поровну на
//     все спринты, где он занят;
//   • задачи — во всех остальных случаях, как на «Спринте». Ёмкость — личная норма
//     «задач в неделю» на длину спринта, тоже без дежурств и отпуска.
//
// Задача целиком считается на того, кто за неё отвечает (первый исполнитель), —
// поэтому сумма по людям сходится со спринтом. Отменённые работой не считаются.
import { projectRoleLabel, type ProjectRole } from '@avateam/shared';
import type { LoadPerson, LoadSprint, LoadTask, PeopleLoad } from '../api';
import { ddmm, points, pointsText, tasksText } from './backlog-rows';
import { i18n, intlLocale, t as tr, tp } from '@/i18n';
export { points };
import type { DevTone } from './dev-tones';

export type LoadUnit = 'points' | 'tasks';
/** Свободная единица — это ещё не место под задачу: «11 из 12» — норма. */
const FREE_FROM = 2;
/** Спринт без дат считаем двухнедельным. */
const DEFAULT_WORKDAYS = 10;
const MAX_ADVICE = 5;
const DAY_MS = 86_400_000;

export const unitText = (n: number, unit: LoadUnit): string => (unit === 'points' ? pointsText(n) : tasksText(n));
export const valueOf = (t: LoadTask, unit: LoadUnit): number => (unit === 'tasks' ? 1 : t.estimate ?? 0);
export const isOpen = (t: LoadTask): boolean => !t.done && !t.cancelled;
/** Кто отвечает за задачу; null — никто. */
export const ownerOf = (t: LoadTask): number | null => t.assigneeIds[0] ?? null;
const round1 = (n: number): number => Math.round(n * 10) / 10;
const sum = (values: readonly number[]): number => round1(values.reduce((a, b) => a + b, 0));

// --- Единица ---

export interface UnitChoice { unit: LoadUnit; /** Почему очков нет; null — очки доступны. */ why: string | null }

export function unitOf(sprints: readonly LoadSprint[], tasks: readonly LoadTask[]): UnitChoice {
  const busy = sprints.filter((s) => tasks.some((t) => t.sprintKey === s.key && !t.cancelled));
  if (!busy.length) return { unit: 'tasks', why: tr('в идущих спринтах нет задач') };
  const noEstimates = busy.filter((s) => !tasks.some((t) => t.sprintKey === s.key && !t.cancelled && (t.estimate ?? 0) > 0));
  if (noEstimates.length) return { unit: 'tasks', why: tr('нет оценок: {v0}', { v0: names(noEstimates) }) };
  const noCapacity = busy.filter((s) => !s.capacity);
  if (noCapacity.length) return { unit: 'tasks', why: tr('не указана ёмкость: {v0}', { v0: names(noCapacity) }) };
  return { unit: 'points', why: null };
}
export const sprintTitle = (s: Pick<LoadSprint, 'name' | 'projectName'>): string => (s.projectName ? `${s.projectName} · ${s.name}` : s.name);
const names = (sprints: readonly LoadSprint[]): string =>
  sprints.slice(0, 2).map(sprintTitle).join(', ') + (sprints.length > 2 ? tr(' и ещё {v0}', { v0: sprints.length - 2 }) : '');

// --- Ёмкость ---

/** Рабочие дни спринта, в которые человек не в отпуске. Праздники не учитываются, как и на «Спринте». */
export function workdaysIn(s: Pick<LoadSprint, 'startsOn' | 'endsOn'>, person?: LoadPerson): number {
  if (!s.startsOn || !s.endsOn) return person?.capacity?.onVacation ? 0 : DEFAULT_WORKDAYS;
  const { vacationFrom: from, vacationTo: to } = person?.capacity ?? {};
  let n = 0;
  for (let at = Date.parse(s.startsOn), end = Date.parse(s.endsOn); at <= end; at += DAY_MS) {
    const day = new Date(at);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    const iso = day.toISOString().slice(0, 10);
    if (!(from && to && iso >= from && iso <= to)) n += 1;
  }
  return n;
}

/** Сколько задач человек может взять за спринт. Доля дежурств считается от часов: сервер отдаёт её округлённой. */
function tasksIn(s: LoadSprint, person: LoadPerson): number {
  const c = person.capacity;
  if (!c) return 0;
  const free = c.weeklyHours > 0 ? c.hoursAfterDuty / c.weeklyHours : c.dutyFactor;
  return c.weeklyTasks * free * (workdaysIn(s, person) / 5);
}

const PLANNING_ROLES: readonly ProjectRole[] = ['product_manager', 'cto'];
/** Менеджер и CTO без задач в спринте работу на себя не берут — места у них нет. */
const onlyPlans = (p: LoadPerson): boolean => p.roles.length > 0 && p.roles.every((r) => PLANNING_ROLES.includes(r));

/** Отвечает за проект, а чем занят в нём — не сказано: исполнителем без задач его не считаем. */
const onlyLeads = (s: LoadSprint, p: LoadPerson): boolean => !p.roles.length && (s.leadIds ?? []).includes(p.userId);

/** Кто делает спринт: команда проекта и все, на ком в нём есть задачи. */
function crewOf(s: LoadSprint, tasks: readonly LoadTask[], people: ReadonlyMap<number, LoadPerson>): number[] {
  const owners = tasks.filter((t) => t.sprintKey === s.key && !t.cancelled).flatMap((t) => ownerOf(t) ?? []);
  const team = s.teamIds.filter((id) => { const p = people.get(id); return p?.capacity && !onlyPlans(p) && !onlyLeads(s, p); });
  return [...new Set([...team, ...owners])];
}

/** Ёмкость спринта по людям: целыми очками, сумма равна ёмкости спринта. */
export function shareCapacity(capacity: number, weights: ReadonlyMap<number, number>): Map<number, number> {
  const total = [...weights.values()].reduce((a, b) => a + b, 0);
  if (total <= 0) return new Map();
  const exact = [...weights].map(([id, w]) => ({ id, value: (capacity * w) / total }));
  const shares = new Map(exact.map((e) => [e.id, Math.floor(e.value)]));
  const rest = Math.round(capacity) - [...shares.values()].reduce((a, b) => a + b, 0);
  exact.sort((a, b) => (b.value % 1) - (a.value % 1) || a.id - b.id);
  for (const e of exact.slice(0, Math.max(0, rest))) shares.set(e.id, shares.get(e.id)! + 1);
  return shares;
}

// --- Строки ---

/** over — взял больше, чем может; free — есть место; away — в отпуске; none — работать над спринтом ему некогда. */
export type LoadState = 'over' | 'ok' | 'free' | 'away' | 'none' | 'inactive';

export interface LoadPart { key: string; name: string; value: number }

export interface LoadRow {
  person: LoadPerson;
  state: LoadState;
  taken: number;
  capacity: number;
  /** Больше нуля — место, меньше — перегруз. */
  free: number;
  /** Чья это работа: по продуктам — для полосы, по проектам — для подписи. */
  products: LoadPart[];
  projects: LoadPart[];
  tasks: LoadTask[];
  /** Чем занят сейчас: начатая задача. */
  now: LoadTask | null;
  /** Задачи без оценки: в очках их не видно. */
  unestimated: number;
  /** Чужие задачи, где он второй исполнитель: сюда не посчитаны. */
  helps: number;
  sprintKeys: string[];
}

export const productOf = (s: LoadSprint): { key: string; name: string } =>
  s.product ? { key: `p${s.product.id}`, name: s.product.title }
    : s.projectId != null ? { key: `p${s.projectId}`, name: s.projectName ?? tr('Проект') }
      : { key: `b${s.boardId}`, name: s.name };
const projectOf = (s: LoadSprint): { key: string; name: string } =>
  s.projectId != null ? { key: `p${s.projectId}`, name: s.projectName ?? tr('Проект') } : { key: `b${s.boardId}`, name: s.name };

function partsOf(tasks: readonly LoadTask[], unit: LoadUnit, of: (t: LoadTask) => { key: string; name: string }): LoadPart[] {
  const parts = new Map<string, LoadPart>();
  for (const t of tasks) {
    const { key, name } = of(t);
    const part = parts.get(key) ?? { key, name, value: 0 };
    part.value = round1(part.value + valueOf(t, unit));
    parts.set(key, part);
  }
  return [...parts.values()].filter((p) => p.value > 0).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, intlLocale()));
}

export interface SprintSum {
  sprint: LoadSprint;
  total: number;
  onPeople: number;
  unassigned: number;
  cancelled: number;
  unestimated: number;
}

export interface LoadView {
  unit: LoadUnit;
  /** Почему считаем не в очках; null — очки доступны. */
  why: string | null;
  /** Люди идущих спринтов: сверху те, кому тяжелее всех. */
  rows: LoadRow[];
  /** Остальные сотрудники и агенты: спринтов у них нет. */
  outside: LoadPerson[];
  unassigned: LoadTask[];
  sums: SprintSum[];
}

const ORDER: Readonly<Record<LoadState, number>> = { over: 0, inactive: 1, ok: 2, free: 3, none: 4, away: 5 };

/** Спринты выбранного продукта; null — все. */
export const sprintsIn = (sprints: readonly LoadSprint[], projectIds: ReadonlySet<number> | null): LoadSprint[] =>
  sprints.filter((s) => !projectIds || (s.projectId != null && projectIds.has(s.projectId)));

/**
 * only — один спринт вместо всех идущих; inTasks — счёт в задачах, даже когда очки доступны;
 * projectIds — проекты выбранного продукта.
 */
export function loadView(data: PeopleLoad, only: string | null = null, inTasks = false, projectIds: ReadonlySet<number> | null = null): LoadView {
  const sprints = sprintsIn(data.sprints, projectIds).filter((s) => only == null || s.key === only);
  const sprintByKey = new Map(sprints.map((s) => [s.key, s]));
  const all = data.tasks.filter((t) => sprintByKey.has(t.sprintKey));
  const live = all.filter((t) => !t.cancelled);
  const { unit: best, why } = unitOf(sprints, all);
  const unit: LoadUnit = inTasks ? 'tasks' : best;
  const people = new Map(data.people.map((p) => [p.userId, p]));

  const crews = new Map(data.sprints.map((s) => [s.key, crewOf(s, data.tasks, people)]));
  // Время у человека одно: кто сразу в двух спринтах, в каждый приносит половину.
  // Считается по всем спринтам, чтобы место в спринте не менялось от выбора на экране.
  const sprintsOf = new Map<number, number>();
  for (const id of [...crews.values()].flat()) sprintsOf.set(id, (sprintsOf.get(id) ?? 0) + 1);
  const capacity = new Map<number, number>();
  for (const s of sprints) {
    const weights = new Map(crews.get(s.key)!.map((id) => [id, tasksIn(s, people.get(id)!)]));
    if (unit === 'points') {
      const shared = new Map([...weights].map(([id, w]) => [id, w / sprintsOf.get(id)!]));
      for (const [id, n] of shareCapacity(s.capacity ?? 0, shared)) capacity.set(id, (capacity.get(id) ?? 0) + n);
    } else {
      // Спринты идут одновременно, поэтому берём самый длинный, а не сумму.
      for (const [id, n] of weights) capacity.set(id, Math.max(capacity.get(id) ?? 0, Math.round(n)));
    }
  }

  const rows = [...new Set(sprints.flatMap((s) => crews.get(s.key)!))].map((id): LoadRow => {
    const person = people.get(id)!;
    const tasks = live.filter((t) => ownerOf(t) === id);
    const taken = sum(tasks.map((t) => valueOf(t, unit)));
    const cap = capacity.get(id) ?? 0;
    const free = round1(cap - taken);
    return {
      person, taken, capacity: cap, free, tasks,
      state: !person.capacity ? 'inactive' : free < 0 ? 'over' : person.capacity.onVacation ? 'away'
        : cap === 0 ? 'none' : free >= FREE_FROM ? 'free' : 'ok',
      products: partsOf(tasks, unit, (t) => productOf(sprintByKey.get(t.sprintKey)!)),
      projects: partsOf(tasks, unit, (t) => projectOf(sprintByKey.get(t.sprintKey)!)),
      now: tasks.find((t) => t.active) ?? null,
      unestimated: unit === 'points' ? tasks.filter((t) => t.estimate == null).length : 0,
      helps: live.filter((t) => isOpen(t) && ownerOf(t) !== id && t.assigneeIds.includes(id)).length,
      sprintKeys: sprints.filter((s) => crews.get(s.key)!.includes(id)).map((s) => s.key),
    };
  }).sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.state === 'free' ? b.free - a.free : a.free - b.free)
    || a.person.name.localeCompare(b.person.name, intlLocale()));

  const inRows = new Set(rows.map((r) => r.person.userId));
  return {
    unit, why, rows,
    outside: data.people.filter((p) => p.capacity && !inRows.has(p.userId))
      .sort((a, b) => b.inProgressCount - a.inProgressCount || b.openCount - a.openCount || a.name.localeCompare(b.name, intlLocale())),
    unassigned: live.filter((t) => isOpen(t) && ownerOf(t) == null).sort((a, b) => valueOf(b, unit) - valueOf(a, unit) || a.id - b.id),
    sums: sprints.map((sprint) => {
      const mine = all.filter((t) => t.sprintKey === sprint.key);
      const of = (list: readonly LoadTask[]): number => sum(list.map((t) => valueOf(t, unit)));
      return {
        sprint, total: of(mine),
        onPeople: of(mine.filter((t) => !t.cancelled && ownerOf(t) != null)),
        unassigned: of(mine.filter((t) => !t.cancelled && ownerOf(t) == null)),
        cancelled: of(mine.filter((t) => t.cancelled)),
        unestimated: mine.filter((t) => !t.cancelled && t.estimate == null).length,
      };
    }),
  };
}

// --- Слова ---

export function stateMark(row: LoadRow, unit: LoadUnit): { label: string; tone: DevTone; title: string } {
  const who = tr('{v0} из {v1}', { v0: points(row.taken), v1: points(row.capacity) });
  switch (row.state) {
    case 'over': return { label: tr('перегруз {v0}', { v0: points(-row.free) }), tone: 'danger', title: tr('Перегруз на {v0}: {v1}', { v0: unitText(-row.free, unit), v1: who }) };
    case 'free': return { label: tr('запас {v0}', { v0: points(row.free) }), tone: 'success', title: tr('Есть место: может взять ещё {v0}', { v0: unitText(row.free, unit) }) };
    case 'away': return { label: tr('в отпуске'), tone: 'neutral', title: tr('В отпуске до {v0}', { v0: ddmm(row.person.capacity!.vacationTo!) }) };
    case 'none': return { label: tr('нет времени'), tone: 'neutral', title: tr('Отпуск или дежурства заняли весь спринт') };
    case 'inactive': return { label: tr('учётка отключена'), tone: 'warning', title: tr('Задачи надо передать: учётка не активна') };
    default: return { label: tr('в норме'), tone: 'neutral', title: who };
  }
}

/** «тимлид, разработчик»; DevOps, QA и CTO остаются прописными. */
export function rolesText(p: LoadPerson): string {
  const roles = p.roles.map(projectRoleLabel).map((l) => (/^[А-ЯЁ][а-яё]/.test(l) ? l[0]!.toLowerCase() + l.slice(1) : l));
  if (p.kind === 'agent') return [tr('агент'), ...roles].join(', ');
  return roles.join(', ') || tr('роль не указана');
}

/** Вторая строка «Над чем сейчас»: чья работа и что мешает понять её объём. */
export function rowNotes(row: LoadRow): string[] {
  const c = row.person.capacity;
  return [
    ...row.projects.map((p) => `${p.name} ${points(p.value)}`),
    ...(row.unestimated ? [tr('{v0} без оценки', { v0: row.unestimated })] : []),
    ...(row.helps ? [tr('помогает ещё в {v0}', { v0: row.helps })] : []),
    ...(c?.dutyHoursPerWeek ? [tr('дежурит {v0} ч в неделю', { v0: points(c.dutyHoursPerWeek) })] : []),
    ...(c && vacationNote(c.vacationFrom, c.vacationTo) ? [vacationNote(c.vacationFrom, c.vacationTo)!] : []),
  ];
}

/** Отпуск, который идёт или впереди; прошедший никому не нужен. */
export function vacationNote(from: string | null, to: string | null, now: Date = new Date()): string | null {
  if (!from || !to) return null;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (to < today) return null;
  return from <= today ? tr('отпуск до {v0}', { v0: ddmm(to) }) : tr('отпуск {v0}–{v1}', { v0: ddmm(from), v1: ddmm(to) });
}

// --- Полоса ---

export interface BarPiece { key: string; left: number; width: number; over: boolean }
export interface LoadBar { pieces: BarPiece[]; capacity: number }

/** Шкала одна на всех — полосы сравнимы. Тот, кто взял втрое больше всех норм, остальных в точку не сожмёт. */
export function barScale(rows: readonly LoadRow[]): number {
  const cap = Math.max(1, ...rows.map((r) => r.capacity));
  return Math.min(Math.max(cap, ...rows.map((r) => r.taken)), cap * 3);
}

/** Куски полосы в процентах шкалы. Всё, что правее границы ёмкости, — перегруз, чей бы ни был продукт. */
export function barOf(row: LoadRow, scale: number): LoadBar {
  const pct = (n: number): number => Math.min(100, (n / scale) * 100);
  const pieces: BarPiece[] = [];
  let at = 0;
  for (const part of row.products) {
    const end = at + part.value;
    const edge = Math.min(end, Math.max(at, row.capacity));
    for (const [from, to, over] of [[at, edge, false], [edge, end, true]] as const) {
      if (pct(to) > pct(from)) pieces.push({ key: part.key, left: pct(from), width: pct(to) - pct(from), over });
    }
    at = end;
  }
  return { pieces, capacity: pct(row.capacity) };
}

// --- Отборы ---

/** Подпись отбора: роль называет людей, а не должность. */
const ROLE_CHIPS: Partial<Record<ProjectRole, string>> = {
  developer: i18n('Разработчики'), team_lead: i18n('Тимлиды'), designer: i18n('Дизайнеры'), product_manager: i18n('Менеджеры'),
};

export type LoadFilter = 'all' | 'over' | 'free' | 'agents' | ProjectRole;

export function matchesLoad(row: LoadRow, filter: LoadFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'over' || filter === 'free') return row.state === filter;
  return filter === 'agents' ? row.person.kind === 'agent' : row.person.roles.includes(filter);
}

export function loadChips(rows: readonly LoadRow[]): Array<{ key: LoadFilter; label: string; count: number }> {
  const roles = [...new Set(rows.flatMap((r) => r.person.roles))];
  const chips: Array<{ key: LoadFilter; label: string }> = [
    { key: 'all', label: tr('Все') }, { key: 'over', label: tr('Перегружены') }, { key: 'free', label: tr('Есть запас') },
    ...roles.map((r) => ({ key: r, label: ROLE_CHIPS[r] ? tr(ROLE_CHIPS[r]!) : projectRoleLabel(r) })), { key: 'agents', label: tr('Агенты') },
  ];
  return chips.map((c) => ({ ...c, count: rows.filter((r) => matchesLoad(r, c.key)).length }))
    .filter((c) => c.count > 0 || c.key === 'all' || c.key === 'over' || c.key === 'free');
}

// --- Что можно сделать ---

export type Advice =
  | { kind: 'transfer'; key: string; from: LoadRow; to: LoadRow; tasks: LoadTask[]; left: number }
  | { kind: 'assign'; key: string; to: LoadRow; task: LoadTask }
  | { kind: 'stuck'; key: string; from: LoadRow; sprint: LoadSprint };

/** Кому предложить: свободный из той же команды. Самый свободный — первым; room — место с учётом уже предложенного. */
function freest(rows: readonly LoadRow[], sprintKey: string, room: ReadonlyMap<number, number>, need: number, not?: number): LoadRow | null {
  return rows
    .filter((r) => r.state === 'free' && r.person.userId !== not && r.sprintKeys.includes(sprintKey) && (room.get(r.person.userId) ?? 0) >= Math.max(1, need))
    .sort((a, b) => room.get(b.person.userId)! - room.get(a.person.userId)!)[0] ?? null;
}

/** Кому отдать каждую задачу без исполнителя, чтобы никого не перегрузить. */
export function shareOut(view: LoadView, room = roomOf(view.rows)): Map<number, LoadRow> {
  const out = new Map<number, LoadRow>();
  for (const task of view.unassigned) {
    if (!task.canChange) continue;
    const need = valueOf(task, view.unit);
    const to = freest(view.rows, task.sprintKey, room, need);
    if (!to) continue;
    room.set(to.person.userId, round1(room.get(to.person.userId)! - need));
    out.set(task.id, to);
  }
  return out;
}
const roomOf = (rows: readonly LoadRow[]): Map<number, number> => new Map(rows.map((r) => [r.person.userId, r.free]));

export function adviceOf(view: LoadView, sprints: readonly LoadSprint[]): Advice[] {
  const room = roomOf(view.rows);
  const out: Advice[] = [];
  for (const from of view.rows.filter((r) => r.state === 'over')) {
    let left = -from.free;
    // Начатое не предлагаем: передавать его на ходу дороже, чем доделать. Задачу
    // вдвоём — тоже: отвечать за неё станет второй исполнитель, а не новый.
    const movable = from.tasks.filter((t) => isOpen(t) && !t.active && t.canChange && t.assigneeIds.length === 1 && valueOf(t, view.unit) > 0)
      .sort((a, b) => valueOf(b, view.unit) - valueOf(a, view.unit) || a.id - b.id);
    let to: LoadRow | null = null;
    const tasks: LoadTask[] = [];
    for (const t of movable) {
      const need = valueOf(t, view.unit);
      if (left <= 0) break;
      to ??= freest(view.rows, t.sprintKey, room, need, from.person.userId);
      if (!to || !to.sprintKeys.includes(t.sprintKey) || room.get(to.person.userId)! < need) continue;
      room.set(to.person.userId, round1(room.get(to.person.userId)! - need));
      left = round1(left - need);
      tasks.push(t);
    }
    if (to && tasks.length) out.push({ kind: 'transfer', key: `t${from.person.userId}`, from, to, tasks, left: Math.max(0, left) });
    else {
      const sprint = sprints.find((s) => from.sprintKeys.includes(s.key) && from.tasks.some((t) => t.sprintKey === s.key));
      if (sprint) out.push({ kind: 'stuck', key: `s${from.person.userId}`, from, sprint });
    }
  }
  const byTask = shareOut(view, room);
  for (const task of view.unassigned) {
    const to = byTask.get(task.id);
    if (to) out.push({ kind: 'assign', key: `a${task.id}`, to, task });
  }
  // Сначала то, что можно сделать прямо сейчас; «разгрузить некем» — в конце.
  return [...out.filter((a) => a.kind !== 'stuck'), ...out.filter((a) => a.kind === 'stuck')].slice(0, MAX_ADVICE);
}

// --- Подписи экрана ---

export function headcount(rows: readonly LoadRow[]): string {
  const agents = rows.filter((r) => r.person.kind === 'agent').length;
  const humans = rows.length - agents;
  return `${humans} ${tp(humans, ['человек', 'человека', 'человек'], ['person', 'people'])}${agents ? tr(' и {v0} {v1}', { v0: agents, v1: tp(agents, ['агент', 'агента', 'агентов'], ['agent', 'agents']) }) : ''}`;
}

/** «Анна К., Павел Р. и ещё 2». */
export function someNames(rows: readonly LoadRow[], max = 2): string {
  const shown = rows.slice(0, max).map((r) => r.person.name).join(', ');
  return rows.length > max ? tr('{v0} и ещё {v1}', { v0: shown, v1: rows.length - max }) : shown;
}

// --- Кому отдать ---

export interface AssignChoice {
  person: LoadPerson;
  /** Из команды спринта этой задачи. */
  crew: boolean;
  note: string;
  /** С этой задачей будет перегружен. */
  over: boolean;
}

/** Кто может взять задачу: свободные сверху, отпускники внизу. Отключённых и того, кто на ней уже есть, нет. */
export function assignChoices(view: LoadView, task: LoadTask): AssignChoice[] {
  const need = valueOf(task, view.unit);
  const rows = view.rows.filter((r) => r.person.capacity && !task.assigneeIds.includes(r.person.userId))
    .sort((a, b) => Number(a.state === 'away') - Number(b.state === 'away') || b.free - a.free || a.person.name.localeCompare(b.person.name, intlLocale()));
  const choices = rows.map((r): AssignChoice => {
    const after = round1(r.taken + need);
    const over = after > r.capacity;
    const was = tr('{v0} из {v1}', { v0: points(r.taken), v1: points(r.capacity) });
    const overNote = over ? tr(', перегруз {v0}', { v0: points(round1(after - r.capacity)) }) : '';
    const note = r.state === 'away' ? stateMark(r, view.unit).title
      : need === 0 ? tr('{v0} · у задачи нет оценки', { v0: was })
        : tr('{v0} → станет {v1}{v2}', { v0: was, v1: points(after), v2: overNote });
    return { person: r.person, crew: r.sprintKeys.includes(task.sprintKey), note, over: over && r.state !== 'away' };
  });
  return [...choices, ...view.outside.filter((p) => !task.assigneeIds.includes(p.userId))
    .map((person): AssignChoice => ({ person, crew: false, note: outsideNote(person), over: false }))];
}

/** Чем занят человек без спринта. */
export function outsideNote(p: LoadPerson): string {
  const c = p.capacity;
  const vacation = c && vacationNote(c.vacationFrom, c.vacationTo);
  return [
    p.openCount
      ? tr('{v0} вне спринтов{v1}', {
          v0: tasksText(p.openCount),
          v1: p.inProgressCount ? tr(', {v0} в работе', { v0: p.inProgressCount }) : '',
        })
      : tr('открытых задач нет'),
    ...(vacation ? [vacation] : []),
  ].join(' · ');
}
