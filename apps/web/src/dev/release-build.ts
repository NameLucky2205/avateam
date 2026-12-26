// Сборка релиза в пять шагов (GitLab #392): объём против ёмкости, группы состава, шаги и
// проверки. Чистые правила; числа — по задачам, доступным смотрящему.
import type { ReleaseBuild, ReleaseBuildMilestone, ReleaseBuildPart, ReleaseCapacity, ReleaseCard, ReleaseTask } from '../api/dev-product-releases';
import { ofPoints, points, pointsText, tasksText } from './backlog-rows';
import type { DevTone } from './dev-tones';
import type { StartCheck } from './product-release';
import { forecastBest, forecastDay, forecastGap, shortDay } from './release-list';
import { sprintsText, usesPoints } from './release-tasks';
import { t as tr, tp } from '@/i18n';

const open = (tasks: readonly ReleaseTask[]): ReleaseTask[] => tasks.filter((t) => !t.closed);
const sum = (tasks: readonly ReleaseTask[]): number => tasks.reduce((n, t) => n + (t.estimate ?? 0), 0);
const unestimated = (tasks: readonly ReleaseTask[]): ReleaseTask[] => tasks.filter((t) => t.estimate === null);
/** «4,2 задачи в неделю»: у дробного числа родительный падеж. */
const paceText = (n: number, inPoints: boolean): string =>
  (inPoints ? pointsText(n) : Number.isInteger(n) ? tasksText(n) : tr('{v0} задачи', { v0: points(n) }));
const forTasks = (n: number): string => `${n} ${tp(n, ['задачу', 'задачи', 'задач'], ['task', 'tasks'])}`;
const ofTasks = (n: number): string => `${n} ${tp(n, ['задачи', 'задач', 'задач'], ['task', 'tasks'])}`;
export const milestonesText = (n: number): string => `${n} ${tp(n, ['веха', 'вехи', 'вех'], ['milestone', 'milestones'])}`;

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
  const brief = guess ? tr('{v0} + {v1} без оценки', { v0: points(sum(tasks)), v1: points(guess) }) : sum(tasks) ? pointsText(sum(tasks)) : '';
  const known = c.workDays !== null && weekly > 0 && c.historyWeeks >= c.minWeeks;
  const limit = known ? Math.floor(weekly * c.workDays! / 5) : null;
  const start = c.after ? tr('после выпуска {v0}, {v1}', { v0: c.after, v1: shortDay(c.from, now) }) : tr('сразу');
  const notes = [
    ...(guess ? [tr('В объём заложено {v0} за {v1} без оценки — по средней в релизе.', { v0: pointsText(guess), v1: forTasks(blind) })] : []),
    ...(limit === null ? [] : [tr('Темп продукта — {v0} в неделю за 12 недель, начало — {v1}.', { v0: paceText(weekly, inPoints), v1: start })]),
    ...(endsOn ? [] : [tr('Укажите срок — тогда будет видно, сколько успеете.')]),
    ...(endsOn && limit === null ? [tr('Ёмкость не посчитать: {v0}.', { v0: forecastGap({ p50: null, p85: null, historyWeeks: c.historyWeeks, minWeeks: c.minWeeks }) })] : []),
  ];
  if (limit === null) return { headline: size ? text(size) : tr('Задач пока нет'), brief, percent: null, over: false, spare: '', notes };
  const left = Math.round((limit - size) * 10) / 10;
  return {
    headline: tr('{v0} из {v1}', { v0: inPoints ? points(size) : size, v1: inPoints ? ofPoints(limit) : ofTasks(limit) }), brief,
    percent: limit > 0 ? Math.min(100, Math.round(size / limit * 100)) : 100,
    over: left < 0, spare: left < 0 ? tr('сверх ёмкости {v0}', { v0: text(-left) }) : tr('запас {v0}', { v0: text(left) }), notes,
  };
}

/** Прогноз состава словами: укладываемся ли в срок. */
export function buildForecast(c: ReleaseCapacity, endsOn: string | null, now: Date): { text: string; tone: 'ok' | 'warn' | 'bad' | null } {
  const { p50 = null, p85 = null } = c.forecast ?? {};
  if (!p50) return { text: '', tone: null };
  const text = [tr('Прогноз {v0}', { v0: forecastDay(c.forecast, now) }), forecastBest(c.forecast, now)].filter(Boolean).join(', ');
  if (!endsOn) return { text, tone: null };
  return p50 > endsOn ? { text: tr('{v0} — позже срока', { v0: text }), tone: 'bad' } : !p85 || p85 > endsOn ? { text: tr('{v0} — впритык к сроку', { v0: text }), tone: 'warn' } : { text: tr('{v0} — успеваете', { v0: text }), tone: 'ok' };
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
    ...build.milestones.map((m) => ({ key: `m${m.id}`, title: tr('Веха · {v0}', { v0: m.title }), tasks: all.filter((t) => t.part?.milestoneId === m.id) })),
    { key: 'carried', title: from.length === 1 ? tr('Перенесено из {v0}', { v0: from[0] }) : tr('Перенесено из прошлых релизов'), tasks: carried },
    { key: 'rest', title: build.milestones.length ? tr('Без вехи') : tr('Все задачи'), tasks: free.filter((t) => !t.carriedFrom) },
  ];
  return groups.filter((g) => g.tasks.length).map((g) => {
    const left = open(g.tasks);
    const blind = unestimated(left).length;
    const waits = waiting(g.tasks).length;
    const size = sum(g.tasks);
    return {
      ...g, sprints: sprintsText(g.tasks),
      summary: [tasksText(g.tasks.length), size ? pointsText(size) : '', blind ? '' : tr('все оценены'), waits ? tr('{v0} {v1} работу вне релиза', { v0: tasksText(waits), v1: tp(waits, ['ждёт', 'ждут', 'ждут'], ['waits for', 'wait for']) }) : '']
        .filter(Boolean).join(' · '),
      tag: waits ? { label: tr('есть зависимость'), tone: 'warning' } : blind ? { label: tr('{v0} без оценки', { v0: blind }), tone: 'warning' }
        : g.key === 'carried' ? { label: tr('перенос'), tone: 'neutral' } : { label: tr('готово к запуску'), tone: 'success' },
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
    check('capacity', tr('Объём влезает в ёмкость'), volume.percent !== null && !volume.over,
      volume.percent === null ? tr('Ёмкость пока не посчитать: нужны срок и история закрытых задач') : `${volume.headline} · ${volume.spare}`),
    check('milestones', tr('Есть хотя бы одна веха'), build.milestones.length > 0, build.milestones.length ? '' : tr('По вехам видно, идёт ли релиз по плану')),
    check('estimates', tr('Все задачи оценены'), !blind.length, blind.length ? tr('{v0} без оценки', { v0: tasksText(blind.length) }) : ''),
    check('waits', tr('Нет неразрешённых зависимостей'), !first,
      first
        ? tr('{v0} ждёт {v1}{v2}', {
            v0: first.key,
            v1: first.part!.waits.map((w) => `${w.key} «${w.title}»`).join(', '),
            v2: waits.length > 1 ? tr(' и ещё {v0}', { v0: tasksText(waits.length - 1) }) : '',
          })
        : ''),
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
    { key: 'business', title: tr('Бизнес-задача'), detail: tr('зачем, для кого, как поймём'), done: !(['why', 'audience', 'success'] as const).some((k) => lost.has(k)) },
    { key: 'terms', title: tr('Версия и срок'), done: !(['version', 'due', 'owner'] as const).some((k) => lost.has(k)),
      detail: [r.version ?? '', r.endsOn ? tr('до {v0}', { v0: shortDay(r.endsOn, now) }) : '', lost.has('owner') ? tr('без ответственного') : ''].filter(Boolean).join(' · ') || tr('не заданы') },
    { key: 'tasks', title: tr('Состав'), detail: tasks.length ? [tasksText(tasks.length), volume?.brief].filter(Boolean).join(' · ') : tr('задач пока нет'), done: tasks.length > 0 },
    { key: 'milestones', title: tr('Вехи'), detail: milestones.length ? milestonesText(milestones.length) : tr('точки с датой'), done: milestones.length > 0 },
  ];
  const now_ = steps.find((s) => !s.done)?.key ?? 'check';
  return [
    ...steps.map(({ done, ...s }): BuildStep => ({
      ...s, current: s.key === now_, tag: done ? { label: tr('готово'), tone: 'success' } : s.key === now_ ? { label: tr('сейчас'), tone: 'info' } : { label: tr('впереди'), tone: 'neutral' },
    })),
    { key: 'check', title: tr('Проверка'), current: now_ === 'check',
      detail: missing ? tr('не заполнено: {v0}', { v0: missing }) : notes ? `${notes} ${tp(notes, ['замечание', 'замечания', 'замечаний'], ['note', 'notes'])}` : tr('можно запускать'),
      tag: missing ? { label: tr('рано'), tone: 'neutral' } : notes ? { label: tr('внимание'), tone: 'warning' } : { label: tr('готово'), tone: 'success' } },
  ];
}
