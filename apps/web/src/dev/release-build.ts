// Сборка релиза в пять шагов (GitLab #392): объём против ёмкости, группы состава, шаги и
// проверки. Чистые правила; числа — по задачам, доступным смотрящему.
import type { ReleaseBuild, ReleaseBuildMilestone, ReleaseBuildPart, ReleaseCapacity, ReleaseCard, ReleaseTask } from '../api/dev-product-releases';
import { ofPoints, points, pointsText, tasksText } from './backlog-rows';
import type { DevTone } from './dev-tones';
import { plural } from './intake-rows';
import type { StartCheck } from './product-release';
import { forecastBest, forecastDay, forecastGap, shortDay } from './release-list';
import { sprintsText, usesPoints } from './release-tasks';

const open = (tasks: readonly ReleaseTask[]): ReleaseTask[] => tasks.filter((t) => !t.closed);
const sum = (tasks: readonly ReleaseTask[]): number => tasks.reduce((n, t) => n + (t.estimate ?? 0), 0);
const unestimated = (tasks: readonly ReleaseTask[]): ReleaseTask[] => tasks.filter((t) => t.estimate === null);
/** «4,2 задачи в неделю»: у дробного числа родительный падеж. */
const paceText = (n: number, inPoints: boolean): string =>
  (inPoints ? pointsText(n) : Number.isInteger(n) ? tasksText(n) : `${points(n)} задачи`);
const forTasks = (n: number): string => `${n} ${plural(n, 'задачу', 'задачи', 'задач')}`;
const ofTasks = (n: number): string => `${n} ${plural(n, 'задачи', 'задач', 'задач')}`;
export const milestonesText = (n: number): string => `${n} ${plural(n, 'веха', 'вехи', 'вех')}`;

// --- Объём и ёмкость ---

export interface ReleaseVolume {
  headline: string;
  /** Очки для шага «Состав»: сумма сходится с headline — «49 + 10 без оценки». Пусто, если оценок нет. */
  brief: string;
  /** null — ёмкость не посчитать: нет срока или истории. */
  percent: number | null;
  over: boolean;
  /** «запас 16 очков» или «сверх ёмкости 5 очков». */
  spare: string;
  /** Откуда взялись числа — строками. */
  notes: string[];
}

/** В очках — когда оценены и почти все задачи релиза, и то, что продукт закрывал; иначе в задачах. */
export function releaseVolume(all: readonly ReleaseTask[], c: ReleaseCapacity, endsOn: string | null, now: Date): ReleaseVolume {
  const tasks = open(all);
  const inPoints = usesPoints(tasks) && c.weeklyPoints !== null;
  const blind = unestimated(tasks).length;
  // Задачу без оценки считаем средней по релизу: ноль сделал бы объём меньше настоящего.
  const guess = inPoints && blind ? Math.round(sum(tasks) / (tasks.length - blind) * blind) : 0;
  const size = inPoints ? sum(tasks) + guess : tasks.length;
  const text = inPoints ? pointsText : tasksText;
  const weekly = inPoints ? c.weeklyPoints! : c.weeklyTasks;
  const brief = guess ? `${points(sum(tasks))} + ${points(guess)} без оценки` : sum(tasks) ? pointsText(sum(tasks)) : '';
  const known = c.workDays !== null && weekly > 0 && c.historyWeeks >= c.minWeeks;
  const limit = known ? Math.floor(weekly * c.workDays! / 5) : null;
  const start = c.after ? `после выпуска ${c.after}, ${shortDay(c.from, now)}` : 'сразу';
  const notes = [
    ...(guess ? [`В объём заложено ${pointsText(guess)} за ${forTasks(blind)} без оценки — по средней в релизе.`] : []),
    ...(limit === null ? [] : [`Темп продукта — ${paceText(weekly, inPoints)} в неделю за 12 недель, начало — ${start}.`]),
    ...(endsOn ? [] : ['Укажите срок — тогда будет видно, сколько успеете.']),
    ...(endsOn && limit === null ? [`Ёмкость не посчитать: ${forecastGap({ p50: null, p85: null, historyWeeks: c.historyWeeks, minWeeks: c.minWeeks })}.`] : []),
  ];
  if (limit === null) return { headline: size ? text(size) : 'Задач пока нет', brief, percent: null, over: false, spare: '', notes };
  const left = Math.round((limit - size) * 10) / 10;
  return {
    headline: `${inPoints ? points(size) : size} из ${inPoints ? ofPoints(limit) : ofTasks(limit)}`, brief,
    percent: limit > 0 ? Math.min(100, Math.round(size / limit * 100)) : 100,
    over: left < 0, spare: left < 0 ? `сверх ёмкости ${text(-left)}` : `запас ${text(left)}`, notes,
  };
}

/** Прогноз состава словами: укладываемся ли в срок. */
export function buildForecast(c: ReleaseCapacity, endsOn: string | null, now: Date): { text: string; tone: 'ok' | 'warn' | 'bad' | null } {
  const { p50 = null, p85 = null } = c.forecast ?? {};
  if (!p50) return { text: '', tone: null };
  const text = [`Прогноз ${forecastDay(c.forecast, now)}`, forecastBest(c.forecast, now)].filter(Boolean).join(', ');
  if (!endsOn) return { text, tone: null };
  return p50 > endsOn ? { text: `${text} — позже срока`, tone: 'bad' } : !p85 || p85 > endsOn ? { text: `${text} — впритык к сроку`, tone: 'warn' } : { text: `${text} — успеваете`, tone: 'ok' };
}

// --- Состав ---

export interface BuildTask extends ReleaseTask { part: ReleaseBuildPart | null }
export interface BuildGroup {
  key: string; title: string; summary: string; sprints: string; tag: { label: string; tone: DevTone }; tasks: BuildTask[];
}

/** Задачи по вехам, затем перенесённые из прошлых релизов и остальные. */
export function buildGroups(tasks: readonly ReleaseTask[], build: Pick<ReleaseBuild, 'milestones' | 'parts'>): BuildGroup[] {
  const parts = new Map(build.parts.map((p) => [p.id, p]));
  const all = tasks.map((t): BuildTask => ({ ...t, part: parts.get(t.id) ?? null }));
  const free = all.filter((t) => t.part?.milestoneId == null);
  const carried = free.filter((t) => t.carriedFrom);
  const from = [...new Set(carried.flatMap((t) => (t.carriedFrom?.name ? [t.carriedFrom.name] : [])))];
  const groups = [
    ...build.milestones.map((m) => ({ key: `m${m.id}`, title: `Веха · ${m.title}`, tasks: all.filter((t) => t.part?.milestoneId === m.id) })),
    { key: 'carried', title: from.length === 1 ? `Перенесено из ${from[0]}` : 'Перенесено из прошлых релизов', tasks: carried },
    { key: 'rest', title: build.milestones.length ? 'Без вехи' : 'Все задачи', tasks: free.filter((t) => !t.carriedFrom) },
  ];
  return groups.filter((g) => g.tasks.length).map((g) => {
    const left = open(g.tasks);
    const blind = unestimated(left).length;
    const waits = waiting(g.tasks).length;
    const size = sum(g.tasks);
    return {
      ...g, sprints: sprintsText(g.tasks),
      summary: [tasksText(g.tasks.length), size ? pointsText(size) : '', blind ? '' : 'все оценены', waits ? `${tasksText(waits)} ${plural(waits, 'ждёт', 'ждут', 'ждут')} работу вне релиза` : '']
        .filter(Boolean).join(' · '),
      tag: waits ? { label: 'есть зависимость', tone: 'warning' } : blind ? { label: `${blind} без оценки`, tone: 'warning' }
        : g.key === 'carried' ? { label: 'перенос', tone: 'neutral' } : { label: 'готово к запуску', tone: 'success' },
    };
  });
}
/** Открытые задачи, которым мешает что-то вне релиза. */
const waiting = (tasks: readonly BuildTask[]): BuildTask[] => tasks.filter((t) => !t.closed && t.part?.waits.length);

// --- Проверки и шаги ---

/** Замечания сборки: запуску не мешают. */
export function buildChecks(tasks: readonly ReleaseTask[], build: ReleaseBuild, volume: ReleaseVolume): StartCheck[] {
  const blind = unestimated(open(tasks));
  const waits = waiting(buildGroups(tasks, build).flatMap((g) => g.tasks));
  const first = waits[0];
  const check = (key: string, title: string, ok: boolean, detail: string): StartCheck => ({ key, title, state: ok ? 'ok' : 'note', detail });
  return [
    check('capacity', 'Объём влезает в ёмкость', volume.percent !== null && !volume.over,
      volume.percent === null ? 'Ёмкость пока не посчитать: нужны срок и история закрытых задач' : `${volume.headline} · ${volume.spare}`),
    check('milestones', 'Есть хотя бы одна веха', build.milestones.length > 0, build.milestones.length ? '' : 'По вехам видно, идёт ли релиз по плану'),
    check('estimates', 'Все задачи оценены', !blind.length, blind.length ? `${tasksText(blind.length)} без оценки` : ''),
    check('waits', 'Нет неразрешённых зависимостей', !first,
      first ? `${first.key} ждёт ${first.part!.waits.map((w) => `${w.key} «${w.title}»`).join(', ')}${waits.length > 1 ? ` и ещё ${tasksText(waits.length - 1)}` : ''}` : ''),
  ];
}

export type BuildStepKey = 'business' | 'terms' | 'tasks' | 'milestones' | 'check';
export interface BuildStep { key: BuildStepKey; title: string; detail: string; tag: { label: string; tone: DevTone }; current: boolean }
/** К какому шагу ведёт проверка. */
export const STEP_OF: Readonly<Record<string, BuildStepKey>> = {
  business: 'business', version: 'terms', owner: 'terms', late: 'terms', tasks: 'tasks', capacity: 'tasks', estimates: 'tasks', waits: 'tasks', milestones: 'milestones',
};

export function buildSteps(
  r: Pick<ReleaseCard, 'missing' | 'version' | 'endsOn'>, tasks: readonly ReleaseTask[], milestones: readonly ReleaseBuildMilestone[], checks: readonly StartCheck[], volume: ReleaseVolume | null, now: Date,
): BuildStep[] {
  const lost = new Set(r.missing.map((m) => m.key));
  const notes = checks.filter((c) => c.state === 'note').length;
  const missing = r.missing.length;
  const steps: Array<Omit<BuildStep, 'tag' | 'current'> & { done: boolean }> = [
    { key: 'business', title: 'Бизнес-задача', detail: 'зачем, для кого, как поймём', done: !(['why', 'audience', 'success'] as const).some((k) => lost.has(k)) },
    { key: 'terms', title: 'Версия и срок', done: !(['version', 'due', 'owner'] as const).some((k) => lost.has(k)),
      detail: [r.version ?? '', r.endsOn ? `до ${shortDay(r.endsOn, now)}` : '', lost.has('owner') ? 'без ответственного' : ''].filter(Boolean).join(' · ') || 'не заданы' },
    { key: 'tasks', title: 'Состав', detail: tasks.length ? [tasksText(tasks.length), volume?.brief].filter(Boolean).join(' · ') : 'задач пока нет', done: tasks.length > 0 },
    { key: 'milestones', title: 'Вехи', detail: milestones.length ? milestonesText(milestones.length) : 'точки с датой', done: milestones.length > 0 },
  ];
  const now_ = steps.find((s) => !s.done)?.key ?? 'check';
  return [
    ...steps.map(({ done, ...s }): BuildStep => ({
      ...s, current: s.key === now_, tag: done ? { label: 'готово', tone: 'success' } : s.key === now_ ? { label: 'сейчас', tone: 'info' } : { label: 'впереди', tone: 'neutral' },
    })),
    { key: 'check', title: 'Проверка', current: now_ === 'check',
      detail: missing ? `не заполнено: ${missing}` : notes ? `${notes} ${plural(notes, 'замечание', 'замечания', 'замечаний')}` : 'можно запускать',
      tag: missing ? { label: 'рано', tone: 'neutral' } : notes ? { label: 'внимание', tone: 'warning' } : { label: 'готово', tone: 'success' } },
  ];
}
