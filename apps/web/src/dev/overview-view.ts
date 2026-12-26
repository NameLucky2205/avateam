// «Обзор проекта» (GitLab #390): что написать в каждой строке и куда она ведёт.
// Отбор и числа приходят с сервера; здесь слова. Чистые функции без Vue.
import type { CodeMr, CodePath, CodeTask } from '../api/dev-code';
import type { ProjectHealth } from '../api';
import type { AttentionReason, AttentionTask, OverviewEvent, OverviewPerson, OverviewSprint, ProjectOverview, SprintStep } from '../api/dev-overview';
import { ddmm, ofPoints, points, pointsText, tasksText } from './backlog-rows';
import { elapsed, pathSteps, REVIEW_LATE_MS, versionOf, type Step } from './code-path';
import { compactDayWithYear } from './dev-dates';
import type { DevMark, DevTone } from './dev-tones';
import { stepLabel } from './my-work';
import { healthLabel } from './project-health';
import { sprintForecast, type SprintInfo, type SprintTotals } from './sprint-view';
import { i18n, intlLocale, t as tr, tp } from '@/i18n';

export type OverviewTarget = { kind: 'record'; id: number } | { kind: 'screen'; screen: 'intake' | 'code' } | { kind: 'link'; href: string };
export interface AttentionRow {
  key: string;
  mark: DevMark;
  title: string;
  note: string;
  who: string;
  whoAvatar?: string | null;
  whoAvatarId?: number | null;
  whoNote: string;
  /** Что открывает название и что — кнопка: у блокера это разные задачи. */
  open: OverviewTarget;
  action: { label: string; target: OverviewTarget };
}

const join = (...parts: Array<string | null | false | undefined>): string => parts.filter(Boolean).join(' · ');
const DAY = 86_400_000;

/** «сегодня, 14:20», «10.12», а прошлогоднее — «10.12.25». */
export function when(iso: string, now: number): string {
  const d = new Date(iso);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return tr('сегодня, {v0}', { v0: d.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' }) });
  return d.getFullYear() === today.getFullYear() ? ddmm(iso) : compactDayWithYear(iso);
}

const namesText = (names: readonly string[]): string =>
  (names.length > 1 ? tr('{v0} и ещё {v1}', { v0: names[0], v1: names.length - 1 }) : names[0] ?? '—');

// --- Требует внимания ---

const ALSO: Record<AttentionReason, string> = {
  returned: i18n('возвращали'), blocked: i18n('заблокирована'), overdue: i18n('просрочена'), unassigned: i18n('без исполнителя'),
};

function reasonNote(t: AttentionTask, reason: AttentionReason, inSprint: boolean): string {
  switch (reason) {
    case 'returned': return !t.returned ? tr('возвращали {v0} {v1}', { v0: t.returns, v1: tp(t.returns, ['раз', 'раза', 'раз'], ['time', 'times']) })
      : t.returns > 1 ? tr('снова вернули с проверки') : tr('вернули с проверки');
    case 'blocked': {
      const [first, ...rest] = t.blockedBy;
      return rest.length
        ? tr('ждёт {v0} «{v1}» и ещё {v2}', { v0: first?.key, v1: first?.title, v2: rest.length })
        : tr('ждёт {v0} «{v1}»', { v0: first?.key, v1: first?.title });
    }
    case 'overdue': return t.dueAt ? tr('срок был {v0}', { v0: compactDayWithYear(t.dueAt) }) : tr('срок прошёл');
    default: return inSprint ? tr('в спринте без исполнителя') : tr('начата, а исполнителя нет');
  }
}

function taskRow(t: AttentionTask, inSprint: boolean): AttentionRow {
  const [main, ...also] = t.reasons;
  const reason = main!;
  const marks: Record<AttentionReason, DevMark> = {
    returned: { label: t.returns > 1 ? tr('возврат {v0}', { v0: t.returns }) : tr('возврат'), tone: 'danger' },
    blocked: { label: tr('блокер'), tone: 'warning' },
    overdue: { label: tr('просрочена'), tone: 'danger' },
    unassigned: { label: tr('никого'), tone: 'warning' },
  };
  const open: OverviewTarget = { kind: 'record', id: t.id };
  const blocker = reason === 'blocked' ? t.blockedBy[0] : undefined;
  return {
    key: `t${t.id}`, mark: marks[reason], title: t.title,
    note: join(t.key, reasonNote(t, reason, inSprint), ...also.map((r) => tr(ALSO[r]))),
    who: namesText(t.assignees.map((a) => a.name)),
    whoAvatar: t.assignees[0]?.name ?? null,
    whoAvatarId: t.assignees[0]?.id ?? null,
    whoNote: reason === 'blocked' && t.estimate != null && t.estimate > 0 ? tr('{v0} под угрозой', { v0: pointsText(t.estimate) }) : stepLabel({ ...t, onProdSince: null }),
    open,
    action: blocker ? { label: tr('К блокеру'), target: { kind: 'record', id: blocker.id } }
      : { label: reason === 'unassigned' ? tr('Назначить') : tr('Открыть'), target: open },
  };
}

function reviewRow(m: CodeMr, tasks: ReadonlyMap<number, CodeTask>, now: number): AttentionRow {
  const task = m.taskIds.flatMap((id) => tasks.get(id) ?? [])[0];
  const build = m.build?.status === 'success' ? tr('сборка зелёная') : m.build?.status === 'failed' ? tr('сборка упала') : null;
  const link: OverviewTarget = { kind: 'link', href: m.url };
  return {
    key: `m${m.repoId}:${m.iid}`, mark: { label: tr('ревью {v0}', { v0: elapsed(m.since, now) }), tone: 'warning' }, title: task?.title ?? m.title,
    note: join(task ? task.taskKey ?? `AVA-${task.id}` : tr('без задачи'), `MR ${m.iid}`, build),
    who: m.reviewers.length ? namesText(m.reviewers) : '—',
    whoAvatar: m.reviewers[0] ?? null,
    whoNote: m.reviewers.length ? tr('должен посмотреть') : tr('ревьюер не назначен'),
    open: task ? { kind: 'record', id: task.id } : link, action: { label: tr('К запросу'), target: link },
  };
}

function intakeRow(intake: NonNullable<ProjectOverview['intake']>): AttentionRow {
  const n = intake.stale;
  const target: OverviewTarget = { kind: 'screen', screen: 'intake' };
  const from = intake.staleBy.map((a) => `${a.kind === 'integration' ? 'GitLab' : a.name}: ${a.count}`).join(', ');
  return {
    key: 'intake', mark: { label: tr('разбор'), tone: 'neutral' },
    title: tr('{v0} {v1} в разборе больше суток', { v0: tasksText(n), v1: tp(n, ['лежит', 'лежат', 'лежат'], ['has been waiting', 'have been waiting']) }), note: from,
    who: intake.duty ?? '—', whoAvatar: intake.duty ?? null, whoNote: intake.duty ? tr('на очереди разбирать') : tr('дежурный не назначен'),
    open: target, action: { label: tr('В разбор'), target },
  };
}

/** Задачи по важности причин, за блокерами — ревью дольше трёх дней, последней — очередь разбора. */
export function attentionRows(o: ProjectOverview, code: CodePath | null, now: number): AttentionRow[] {
  const inSprint = o.sprints.length > 0;
  const tasks = new Map(code?.tasks.map((t) => [t.id, t]));
  const late = (code?.mrs.items ?? []).filter((m) => m.state === 'opened' && now - Date.parse(m.since) >= REVIEW_LATE_MS)
    .sort((a, b) => a.since.localeCompare(b.since));
  const urgent = o.attention.filter((t) => t.reasons[0] === 'returned' || t.reasons[0] === 'blocked');
  const rest = o.attention.slice(urgent.length);
  return [
    ...urgent.map((t) => taskRow(t, inSprint)), ...late.map((m) => reviewRow(m, tasks, now)), ...rest.map((t) => taskRow(t, inSprint)),
    ...(o.intake?.stale ? [intakeRow(o.intake)] : []),
  ];
}

/** Тон метки состояния проекта. */
export const HEALTH_TONE: Readonly<Record<ProjectHealth, DevTone>> = { on_track: 'success', at_risk: 'warning', off_track: 'danger' };

// --- Путь и спринт ---

/** Этапы выкладки — те же шаги, что на экране «Код и выкладка». */
export const stageCards = (code: CodePath | null, now: number): Step[] =>
  (code?.scheme === 'on' ? pathSteps(code, now).filter((s) => s.key.startsWith('stage-')) : []);

export const sprintInfo = (s: OverviewSprint): SprintInfo => ({
  id: s.source === 'sprint' ? s.id : null, name: s.name, goal: s.goal, startsOn: s.startsOn, endsOn: s.endsOn, capacity: null, state: 'active', result: null,
});

/** Прогноз словами: сколько успеем и что мешает. */
export function sprintOutlook(s: OverviewSprint, o: Pick<ProjectOverview, 'velocity' | 'attention'>, now: Date = new Date()): string {
  const totals: SprintTotals = {
    points: s.points, donePoints: s.donePoints, openPoints: s.openPoints, tasks: s.tasks, doneTasks: s.doneTasks, unestimated: s.unestimated,
  };
  const blind = s.unestimated > 0 ? tr(' Без оценки {v0} — прогноз их не видит.', { v0: tasksText(s.unestimated) }) : '';
  if (s.points === 0) return s.tasks ? tr('Задачи не оценены, прогноза нет.') : tr('В спринте пока нет задач.');
  const forecast = sprintForecast(totals, sprintInfo(s), o.velocity, now);
  if (!forecast) return `${o.velocity ? tr('У спринта нет даты окончания, прогноза нет.') : tr('Прогноз появится, когда команда закроет первый спринт с оценками.')}${blind}`;
  if (forecast.atRisk <= 0) return tr('По скорости команды успеваем всё: {v0}.{v1}', { v0: pointsText(forecast.points), v1: blind });
  const keys = o.attention.filter((t) => t.boardId === s.boardId).slice(0, 3).map((t) => t.key);
  return keys.length
    ? tr('По скорости команды успеваем {v0} из {v1}. Под угрозой {v2}, мешают {v3}.{v4}', { v0: points(forecast.points), v1: ofPoints(s.points), v2: pointsText(forecast.atRisk), v3: keys.join(', '), v4: blind })
    : tr('По скорости команды успеваем {v0} из {v1}. Под угрозой {v2}.{v3}', { v0: points(forecast.points), v1: ofPoints(s.points), v2: pointsText(forecast.atRisk), v3: blind });
}

const STEP_CLASS: Record<SprintStep['key'], string> = {
  done: 'bg-status-success-icon', stage: 'bg-status-info-icon', review: 'bg-status-warning-icon', active: 'bg-muted-foreground', todo: 'bg-muted-foreground/30',
};
export interface StepPart { name: string; text: string; cls: string; grow: number }
/** Полоса по шагам: ширина — очки, а где их нет — задачи. */
export function stepParts(steps: readonly SprintStep[]): StepPart[] {
  const byPoints = steps.some((s) => s.points > 0);
  return steps.map((s) => ({
    name: s.name, cls: STEP_CLASS[s.key],
    text: byPoints ? tr('{v0} · {v1} оч.', { v0: s.tasks, v1: points(s.points) }) : String(s.tasks),
    // Шаг без единого очка всё равно виден: там есть задачи.
    grow: byPoints ? Math.max(s.points, 0.5) : s.tasks,
  }));
}

// --- Лента ---

export interface FeedRow {
  key: string;
  at: string;
  by: OverviewPerson;
  title: string;
  note: string;
  target: OverviewTarget | null;
}
const SYSTEM_NAME = i18n('Система');
const systemPerson = (): OverviewPerson => ({ id: null, name: tr(SYSTEM_NAME), kind: 'integration' });
const WORD: Record<'review' | 'returned' | 'closed', { one: string; many: string }> = {
  review: { one: i18n('отправлена на проверку'), many: i18n('На проверку отправлено') },
  returned: { one: i18n('возвращена в работу'), many: i18n('Вернули в работу') },
  closed: { one: i18n('закрыта'), many: i18n('Закрыто') },
};

function eventRow(e: OverviewEvent, now: number): FeedRow {
  const base = { at: e.at, by: e.by ?? systemPerson() };
  if (e.kind === 'intake') {
    return {
      ...base, key: `i${e.at}:${e.by?.id}`, title: tr('{v0} {v1} в «Разборе»', { v0: e.count, v1: tp(e.count, ['новая задача', 'новые задачи', 'новых задач'], ['new task', 'new tasks']) }),
      note: join(e.by?.name, when(e.at, now)), target: { kind: 'screen', screen: 'intake' },
    };
  }
  if (e.kind === 'update') return { ...base, key: `u${e.at}`, title: tr('Апдейт: {v0}', { v0: healthLabel(e.health) }), note: join(when(e.at, now), e.summary), target: null };
  return {
    ...base, key: `s${e.at}:${e.task.id}`, title: `${e.task.key} ${tr(WORD[e.kind].one)}`,
    note: join(when(e.at, now), e.task.title), target: { kind: 'record', id: e.task.id },
  };
}

/** Три и больше одинаковых действий одного человека за день — одна строка: массовая правка не вытесняет остальное. */
function folded(events: readonly OverviewEvent[], now: number): FeedRow[] {
  const groups = new Map<string, OverviewEvent[]>();
  for (const e of events) {
    const key = 'task' in e ? `${e.kind}:${e.by?.id}:${new Date(e.at).toDateString()}` : `${e.kind}:${e.at}:${e.by?.id}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  return [...groups].flatMap(([key, list]) => {
    const tasks = list.flatMap((e) => ('task' in e ? [e] : []));
    if (tasks.length < 3) return list.map((e) => eventRow(e, now));
    const last = tasks[0]!;
    return [{
      key, at: last.at, by: last.by ?? systemPerson(), title: `${tr(WORD[last.kind].many)}: ${tasksText(tasks.length)}`, target: null,
      note: join(when(last.at, now), `${tasks.slice(0, 3).map((e) => e.task.key).join(', ')}${tasks.length > 3 ? tr(' и ещё {v0}', { v0: tasks.length - 3 }) : ''}`),
    }];
  });
}

export function feedRows(o: ProjectOverview, code: CodePath | null, now: number): FeedRow[] {
  const deployments: FeedRow[] = (code?.history?.items ?? []).filter((d) => now - Date.parse(d.at) < 14 * DAY).map((d) => {
    const place = code!.stages.find((s) => s.id === d.stageId)?.name ?? d.environment;
    return {
      key: `d${d.id}`, at: d.at, by: { id: null, name: 'GitLab', kind: 'integration' },
      title: `${versionOf(d).value} ${d.status === 'failed' ? tr('выкладка не прошла') : d.rollback ? tr('откат') : tr('выложено')} · ${place}`,
      note: join(when(d.at, now), d.taskIds.length > 0 && tasksText(d.taskIds.length)), target: { kind: 'link', href: d.url },
    };
  });
  return [...folded(o.events, now), ...deployments].sort((a, b) => b.at.localeCompare(a.at));
}

/** «тимлид Иван П. · 5 человек и 2 агента» или «ответственные Иван П., Сергей С. · 5 человек». */
export function teamText(team: ProjectOverview['team']): string {
  const people = team.people ? `${team.people} ${tp(team.people, ['человек', 'человека', 'человек'], ['person', 'people'])}` : '';
  const agents = team.agents ? `${team.agents} ${tp(team.agents, ['агент', 'агента', 'агентов'], ['agent', 'agents'])}` : '';
  const leads = team.leads?.length ? team.leads : team.lead ? [team.lead] : [];
  const leadText = leads.length
    ? `${leads[0]!.role === 'team_lead'
      ? (leads.length > 1 ? tr('тимлиды') : tr('тимлид'))
      : (leads.length > 1 ? tr('ответственные') : tr('ответственный'))} ${leads.map((l) => l.name).join(', ')}`
    : null;
  return join(leadText, [people, agents].filter(Boolean).join(tr(' и ')));
}
