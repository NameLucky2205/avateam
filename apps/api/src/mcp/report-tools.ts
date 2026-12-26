// MCP-инструменты отчётов и обзора раздела «Разработка» (GitLab #455):
//   * dev_report_summary — те же расчёты, что и экран «Отчёты» (report-main.ts):
//     скорость, возвраты, узкое место, время цикла и прогноз релиза;
//   * dev_people_load — те же факты и формулы, что и экран «Люди и загрузка»
//     (people-load.ts): ёмкость, взятая нагрузка, перегруз и запас;
//   * dev_project_overview — те же данные, что и экран «Обзор проекта» (overview.ts
//     + code-path.ts): путь до прода, внимание, недавние события, команда, решения.
import { TASK_DISCIPLINES, type ProjectRole, t as tr } from '@avateam/shared';
import { readCodePath } from '../dev/code-path.js';
import { readOverview } from '../dev/overview.js';
import {
  readPeopleLoad,
  type LoadPerson,
  type LoadSprint,
  type LoadTask,
  type PeopleLoad,
} from '../dev/people-load.js';
import { projectsOfProduct } from '../dev/products.js';
import { assertProjectAccess } from '../dev/project-access.js';
import { readReportMain } from '../dev/report-main.js';
import { parseReportFilter, REPORT_SLICES } from '../dev/report-slice.js';
import { visibleProjectsAmong } from '../dev/visible-projects.js';
import {
  asObject,
  InvalidToolArgs,
  optionalBoolean,
  optionalEnum,
  optionalId,
  optionalNumber,
  optionalString,
  requireId,
  type McpTool,
} from './args.js';

const MIN_PERIODS = 3;
const MAX_PERIODS = 12;
const DEFAULT_PERIODS = 6;

export type PeopleLoadUnit = 'points' | 'tasks';
export type PeopleLoadState = 'over' | 'ok' | 'free' | 'away' | 'none' | 'inactive';

export interface PeopleLoadPart {
  key: string;
  name: string;
  value: number;
}

export interface PeopleLoadRow {
  person: LoadPerson;
  state: PeopleLoadState;
  taken: number;
  capacity: number;
  free: number;
  overload: number;
  products: PeopleLoadPart[];
  projects: PeopleLoadPart[];
  tasks: LoadTask[];
  now: LoadTask | null;
  unestimated: number;
  helps: number;
  sprintKeys: string[];
}

export interface PeopleLoadSprintSum {
  sprint: LoadSprint;
  total: number;
  onPeople: number;
  unassigned: number;
  cancelled: number;
  unestimated: number;
}

export interface PeopleLoadComputed {
  unit: PeopleLoadUnit;
  why: string | null;
  summary: {
    totalPeople: number;
    overloadedCount: number;
    freeCount: number;
    okCount: number;
    awayCount: number;
    inactiveCount: number;
    unassignedCount: number;
    totalSprints: number;
  };
  overloaded: Array<{
    userId: number;
    name: string;
    taken: number;
    capacity: number;
    overload: number;
    sprintKeys: string[];
  }>;
  rows: PeopleLoadRow[];
  outside: LoadPerson[];
  unassigned: LoadTask[];
  sprints: LoadSprint[];
  sums: PeopleLoadSprintSum[];
}

const FREE_FROM = 2;
const DEFAULT_WORKDAYS = 10;
const DAY_MS = 86_400_000;
const PLANNING_ROLES: readonly ProjectRole[] = ['product_manager', 'cto'];
const STATE_ORDER: Readonly<Record<PeopleLoadState, number>> = {
  over: 0,
  inactive: 1,
  ok: 2,
  free: 3,
  none: 4,
  away: 5,
};

const round1 = (n: number): number => Math.round(n * 10) / 10;
const sumNums = (values: readonly number[]): number => round1(values.reduce((a, b) => a + b, 0));
const ownerOf = (t: LoadTask): number | null => t.assigneeIds[0] ?? null;
const isOpenTask = (t: LoadTask): boolean => !t.done && !t.cancelled;
const valueOf = (t: LoadTask, unit: PeopleLoadUnit): number => (unit === 'tasks' ? 1 : (t.estimate ?? 0));
const sprintTitle = (s: Pick<LoadSprint, 'name' | 'projectName'>): string =>
  (s.projectName ? `${s.projectName} · ${s.name}` : s.name);
const sprintNames = (sprints: readonly LoadSprint[]): string =>
  sprints.slice(0, 2).map(sprintTitle).join(', ') + (sprints.length > 2 ? ` и ещё ${sprints.length - 2}` : '');

function unitOf(sprints: readonly LoadSprint[], tasks: readonly LoadTask[]): { unit: PeopleLoadUnit; why: string | null } {
  const busy = sprints.filter((s) => tasks.some((t) => t.sprintKey === s.key && !t.cancelled));
  if (!busy.length) return { unit: 'tasks', why: 'в идущих спринтах нет задач' };
  const noEstimates = busy.filter((s) => !tasks.some((t) => t.sprintKey === s.key && !t.cancelled && (t.estimate ?? 0) > 0));
  if (noEstimates.length) return { unit: 'tasks', why: `нет оценок: ${sprintNames(noEstimates)}` };
  const noCapacity = busy.filter((s) => !s.capacity);
  if (noCapacity.length) return { unit: 'tasks', why: `не указана ёмкость: ${sprintNames(noCapacity)}` };
  return { unit: 'points', why: null };
}

function workdaysIn(s: Pick<LoadSprint, 'startsOn' | 'endsOn'>, person?: LoadPerson): number {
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

function tasksIn(s: LoadSprint, person: LoadPerson): number {
  const c = person.capacity;
  if (!c) return 0;
  const free = c.weeklyHours > 0 ? c.hoursAfterDuty / c.weeklyHours : c.dutyFactor;
  return c.weeklyTasks * free * (workdaysIn(s, person) / 5);
}

const onlyPlans = (p: LoadPerson): boolean => p.roles.length > 0 && p.roles.every((r) => PLANNING_ROLES.includes(r));
const onlyLeads = (s: LoadSprint, p: LoadPerson): boolean => !p.roles.length && (s.leadIds ?? []).includes(p.userId);

function crewOf(s: LoadSprint, tasks: readonly LoadTask[], people: ReadonlyMap<number, LoadPerson>): number[] {
  const owners = tasks.filter((t) => t.sprintKey === s.key && !t.cancelled).flatMap((t) => ownerOf(t) ?? []);
  const team = s.teamIds.filter((id) => {
    const p = people.get(id);
    return p?.capacity && !onlyPlans(p) && !onlyLeads(s, p);
  });
  return [...new Set([...team, ...owners])];
}

function shareCapacity(capacity: number, weights: ReadonlyMap<number, number>): Map<number, number> {
  const total = [...weights.values()].reduce((a, b) => a + b, 0);
  if (total <= 0) return new Map();
  const exact = [...weights].map(([id, w]) => ({ id, value: (capacity * w) / total }));
  const shares = new Map(exact.map((e) => [e.id, Math.floor(e.value)]));
  const rest = Math.round(capacity) - [...shares.values()].reduce((a, b) => a + b, 0);
  exact.sort((a, b) => (b.value % 1) - (a.value % 1) || a.id - b.id);
  for (const e of exact.slice(0, Math.max(0, rest))) shares.set(e.id, shares.get(e.id)! + 1);
  return shares;
}

const productPartOf = (s: LoadSprint): { key: string; name: string } =>
  s.product ? { key: `p${s.product.id}`, name: s.product.title }
    : s.projectId != null ? { key: `p${s.projectId}`, name: s.projectName ?? 'Проект' }
      : { key: `b${s.boardId}`, name: s.name };

const projectPartOf = (s: LoadSprint): { key: string; name: string } =>
  s.projectId != null ? { key: `p${s.projectId}`, name: s.projectName ?? 'Проект' } : { key: `b${s.boardId}`, name: s.name };

function partsOf(
  tasks: readonly LoadTask[],
  unit: PeopleLoadUnit,
  of: (t: LoadTask) => { key: string; name: string },
): PeopleLoadPart[] {
  const parts = new Map<string, PeopleLoadPart>();
  for (const t of tasks) {
    const { key, name } = of(t);
    const part = parts.get(key) ?? { key, name, value: 0 };
    part.value = round1(part.value + valueOf(t, unit));
    parts.set(key, part);
  }
  return [...parts.values()].filter((p) => p.value > 0).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'ru'));
}

/**
 * Расчёт экрана «Люди и загрузка» 1:1 с apps/web/src/dev/people-load.ts:
 * единица (points/tasks), ёмкость по людям с учётом отпусков, дежурств и параллельных спринтов,
 * перегруз, запас и нераспределённые задачи.
 */
export function computePeopleLoadView(
  data: PeopleLoad,
  opts: { sprintKey?: string | null; inTasks?: boolean; projectIds?: ReadonlySet<number> | null } = {},
): PeopleLoadComputed {
  const only = opts.sprintKey ?? null;
  const inTasks = opts.inTasks ?? false;
  const projectIds = opts.projectIds ?? null;

  const sprints = data.sprints
    .filter((s) => !projectIds || (s.projectId != null && projectIds.has(s.projectId)))
    .filter((s) => only == null || s.key === only);
  const sprintByKey = new Map(sprints.map((s) => [s.key, s]));
  const all = data.tasks.filter((t) => sprintByKey.has(t.sprintKey));
  const live = all.filter((t) => !t.cancelled);
  const { unit: best, why } = unitOf(sprints, all);
  const unit: PeopleLoadUnit = inTasks ? 'tasks' : best;
  const people = new Map(data.people.map((p) => [p.userId, p]));

  const crews = new Map(data.sprints.map((s) => [s.key, crewOf(s, data.tasks, people)]));
  const sprintsOf = new Map<number, number>();
  for (const id of [...crews.values()].flat()) sprintsOf.set(id, (sprintsOf.get(id) ?? 0) + 1);

  const capacity = new Map<number, number>();
  for (const s of sprints) {
    const weights = new Map(crews.get(s.key)!.map((id) => [id, tasksIn(s, people.get(id)!)]));
    if (unit === 'points') {
      const shared = new Map([...weights].map(([id, w]) => [id, w / sprintsOf.get(id)!]));
      for (const [id, n] of shareCapacity(s.capacity ?? 0, shared)) capacity.set(id, (capacity.get(id) ?? 0) + n);
    } else {
      for (const [id, n] of weights) capacity.set(id, Math.max(capacity.get(id) ?? 0, Math.round(n)));
    }
  }

  const rows = [...new Set(sprints.flatMap((s) => crews.get(s.key)!))]
    .map((id): PeopleLoadRow => {
      const person = people.get(id)!;
      const tasks = live.filter((t) => ownerOf(t) === id);
      const taken = sumNums(tasks.map((t) => valueOf(t, unit)));
      const cap = capacity.get(id) ?? 0;
      const free = round1(cap - taken);
      const overload = free < 0 ? round1(-free) : 0;
      const state: PeopleLoadState = !person.capacity
        ? 'inactive'
        : free < 0
          ? 'over'
          : person.capacity.onVacation
            ? 'away'
            : cap === 0
              ? 'none'
              : free >= FREE_FROM
                ? 'free'
                : 'ok';
      return {
        person,
        state,
        taken,
        capacity: cap,
        free,
        overload,
        products: partsOf(tasks, unit, (t) => productPartOf(sprintByKey.get(t.sprintKey)!)),
        projects: partsOf(tasks, unit, (t) => projectPartOf(sprintByKey.get(t.sprintKey)!)),
        tasks,
        now: tasks.find((t) => t.active) ?? null,
        unestimated: unit === 'points' ? tasks.filter((t) => t.estimate == null).length : 0,
        helps: live.filter((t) => isOpenTask(t) && ownerOf(t) !== id && t.assigneeIds.includes(id)).length,
        sprintKeys: sprints.filter((s) => crews.get(s.key)!.includes(id)).map((s) => s.key),
      };
    })
    .sort((a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state]
      || (a.state === 'free' ? b.free - a.free : a.free - b.free)
      || a.person.name.localeCompare(b.person.name, 'ru'),
    );

  const inRows = new Set(rows.map((r) => r.person.userId));
  const outside = data.people
    .filter((p) => p.capacity && !inRows.has(p.userId))
    .sort((a, b) => b.inProgressCount - a.inProgressCount || b.openCount - a.openCount || a.name.localeCompare(b.name, 'ru'));
  const unassigned = live
    .filter((t) => isOpenTask(t) && ownerOf(t) == null)
    .sort((a, b) => valueOf(b, unit) - valueOf(a, unit) || a.id - b.id);
  const sums: PeopleLoadSprintSum[] = sprints.map((sprint) => {
    const mine = all.filter((t) => t.sprintKey === sprint.key);
    const of = (list: readonly LoadTask[]): number => sumNums(list.map((t) => valueOf(t, unit)));
    return {
      sprint,
      total: of(mine),
      onPeople: of(mine.filter((t) => !t.cancelled && ownerOf(t) != null)),
      unassigned: of(mine.filter((t) => !t.cancelled && ownerOf(t) == null)),
      cancelled: of(mine.filter((t) => t.cancelled)),
      unestimated: mine.filter((t) => !t.cancelled && t.estimate == null).length,
    };
  });

  const overloaded = rows
    .filter((r) => r.state === 'over')
    .map((r) => ({
      userId: r.person.userId,
      name: r.person.name,
      taken: r.taken,
      capacity: r.capacity,
      overload: r.overload,
      sprintKeys: r.sprintKeys,
    }));

  return {
    unit,
    why,
    summary: {
      totalPeople: rows.length,
      overloadedCount: overloaded.length,
      freeCount: rows.filter((r) => r.state === 'free').length,
      okCount: rows.filter((r) => r.state === 'ok').length,
      awayCount: rows.filter((r) => r.state === 'away').length,
      inactiveCount: rows.filter((r) => r.state === 'inactive').length,
      unassignedCount: unassigned.length,
      totalSprints: sprints.length,
    },
    overloaded,
    rows,
    outside,
    unassigned,
    sprints,
    sums,
  };
}

export const reportTools: McpTool[] = [
  {
    name: 'dev_report_summary',
    description:
      'Сводный отчёт раздела «Разработка» (те же расчёты, что экран «Отчёты»): '
      + 'скорость по спринтам/неделям (speed), возвраты и их причины (returns), время по шагам и узкое место (path), '
      + 'выкладки (deliveries) и прогноз релиза (release). Фильтры: projectId, productId, periods (3..12), releaseId, slice, discipline.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'integer', minimum: 1, description: 'id проекта (если не задан — по всем видимым проектам)' },
        productId: { type: 'integer', minimum: 1, description: 'id продукта (если projectId не задан, отчёт строится по продукту)' },
        periods: {
          type: 'integer',
          minimum: MIN_PERIODS,
          maximum: MAX_PERIODS,
          description: `Число последних спринтов/недель (${MIN_PERIODS}..${MAX_PERIODS}, по умолчанию ${DEFAULT_PERIODS})`,
        },
        releaseId: { type: 'integer', minimum: 1, description: 'id релиза для прогноза (по умолчанию — ближайший открытый)' },
        slice: {
          type: 'string',
          enum: [...REPORT_SLICES],
          description: 'Срез задач: all (по умолчанию), code, nocode, unsorted',
        },
        discipline: {
          type: 'string',
          enum: [...TASK_DISCIPLINES],
          description: 'Фильтр по направлению (frontend, backend, qa, design и др.)',
        },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args ?? {});
      const projectId = optionalId(obj, 'projectId');
      const productId = optionalId(obj, 'productId');
      const releaseId = optionalId(obj, 'releaseId');
      const rawPeriods = optionalNumber(obj, 'periods');
      let periods = DEFAULT_PERIODS;
      if (rawPeriods !== undefined) {
        if (!Number.isInteger(rawPeriods) || rawPeriods < MIN_PERIODS || rawPeriods > MAX_PERIODS) {
          throw new InvalidToolArgs(tr('Поле "periods" должно быть целым числом от {v0} до {v1}', { v0: MIN_PERIODS, v1: MAX_PERIODS }), {
            code: 'invalid_args',
            hint: tr('Укажите periods в диапазоне {v0}..{v1}.', { v0: MIN_PERIODS, v1: MAX_PERIODS }),
          });
        }
        periods = rawPeriods;
      }
      const slice = optionalEnum(obj, 'slice', REPORT_SLICES);
      const discipline = optionalString(obj, 'discipline');
      const filter = parseReportFilter({ slice, discipline });
      if ('error' in filter) {
        throw new InvalidToolArgs(filter.error, {
          code: 'invalid_args',
          allowed: [...REPORT_SLICES],
        });
      }

      const effectiveProjectId = projectId ?? productId ?? null;
      // Сначала проверяем видимость проекта (как в HTTP GET /dev/reports/main), чтобы чужой дал 404.
      if (effectiveProjectId !== null) {
        await assertProjectAccess(effectiveProjectId, viewer);
      }

      return readReportMain(
        { projectId: effectiveProjectId, periods, releaseId: releaseId ?? null, filter },
        viewer,
      );
    },
  },
  {
    name: 'dev_people_load',
    description:
      'Загрузка команды в идущих спринтах (те же факты и формулы, что экран «Люди и загрузка»): '
      + 'ёмкость, взятая работа, перегруз (overloaded), запас и задачи без исполнителя. '
      + 'Фильтры: productId, projectId, sprintKey, inTasks.',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'integer', minimum: 1, description: 'Фильтр по id продукта (включая вложенные видимые проекты)' },
        projectId: { type: 'integer', minimum: 1, description: 'Фильтр по id конкретного проекта' },
        sprintKey: { type: 'string', description: 'Ключ одного спринта (например sprint:12 или board:40)' },
        inTasks: { type: 'boolean', description: 'true — считать в задачах, даже когда доступны очки (по умолчанию false)' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args ?? {});
      const productId = optionalId(obj, 'productId');
      const projectId = optionalId(obj, 'projectId');
      const sprintKey = optionalString(obj, 'sprintKey')?.trim() || null;
      const inTasks = optionalBoolean(obj, 'inTasks') ?? false;

      let projectIds: Set<number> | null = null;
      if (projectId !== undefined) {
        await assertProjectAccess(projectId, viewer);
        projectIds = new Set([projectId]);
      } else if (productId !== undefined) {
        await assertProjectAccess(productId, viewer);
        const family = await projectsOfProduct(productId);
        projectIds = await visibleProjectsAmong(viewer, family);
      }

      const raw = await readPeopleLoad(viewer);
      return computePeopleLoadView(raw, { sprintKey, inTasks, projectIds });
    },
  },
  {
    name: 'dev_project_overview',
    description:
      'Обзор проекта (те же серверные расчёты, что экран «Обзор проекта»): '
      + 'путь до прода (разбор, бэклог, активные спринты, поток, выкладки codePath), задачи требующие внимания (attention), '
      + 'недавние события (events), состав команды, ближайший релиз/веха и принятые решения.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'integer', minimum: 1, description: 'id проекта' },
        includeCodePath: {
          type: 'boolean',
          description: 'Включить этапы пути кода до прода из readCodePath (по умолчанию true)',
        },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const projectId = requireId(obj, 'projectId');
      const includeCodePath = optionalBoolean(obj, 'includeCodePath') ?? true;

      const [overview, codePath] = await Promise.all([
        readOverview(projectId, viewer),
        includeCodePath ? readCodePath(projectId, viewer) : Promise.resolve(null),
      ]);

      return {
        ...overview,
        ...(codePath
          ? {
              codePath: {
                scheme: codePath.scheme,
                schemeProduct: codePath.schemeProduct,
                reposCount: codePath.repos.length,
                stages: codePath.stages.map((s) => ({
                  id: s.id,
                  name: s.name,
                  kind: s.kind,
                  tasksTotal: s.tasksTotal,
                  waitingMrsTotal: s.waiting?.total ?? 0,
                  targets: s.targets.map((t) => ({
                    repoId: t.repoId,
                    branch: t.branch,
                    environment: t.environment,
                    current: t.current,
                    latest: t.latest,
                  })),
                })),
                stats: codePath.stats,
              },
            }
          : {}),
      };
    },
  },
];
