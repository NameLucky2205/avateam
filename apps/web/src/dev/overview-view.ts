// «Обзор проекта» (GitLab #390): что написать в каждой строке и куда она ведёт.
// Отбор и числа приходят с сервера; здесь слова. Чистые функции без Vue.
import type { CodeMr, CodePath, CodeTask } from '../api/dev-code';
import type { ProjectHealth } from '../api';
import type { AttentionReason, AttentionTask, OverviewEvent, OverviewPerson, OverviewSprint, ProjectOverview, SprintStep } from '../api/dev-overview';
import { ddmm, ofPoints, points, pointsText, tasksText } from './backlog-rows';
import { elapsed, pathSteps, REVIEW_LATE_MS, versionOf, type Step } from './code-path';
import { compactDayWithYear } from './dev-dates';
import type { DevMark, DevTone } from './dev-tones';
import { plural } from './intake-rows';
import { stepLabel } from './my-work';
import { healthLabel } from './project-health';
import { sprintForecast, type SprintInfo, type SprintTotals } from './sprint-view';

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
  if (d.toDateString() === today.toDateString()) return `сегодня, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
  return d.getFullYear() === today.getFullYear() ? ddmm(iso) : compactDayWithYear(iso);
}

const namesText = (names: readonly string[]): string =>
  (names.length > 1 ? `${names[0]} и ещё ${names.length - 1}` : names[0] ?? '—');

// --- Требует внимания ---

const ALSO: Record<AttentionReason, string> = {
  returned: 'возвращали', blocked: 'заблокирована', overdue: 'просрочена', unassigned: 'без исполнителя',
};

function reasonNote(t: AttentionTask, reason: AttentionReason, inSprint: boolean): string {
  switch (reason) {
    case 'returned': return !t.returned ? `возвращали ${t.returns} ${plural(t.returns, 'раз', 'раза', 'раз')}`
      : t.returns > 1 ? 'снова вернули с проверки' : 'вернули с проверки';
    case 'blocked': {
      const [first, ...rest] = t.blockedBy;
      return `ждёт ${first?.key} «${first?.title}»${rest.length ? ` и ещё ${rest.length}` : ''}`;
    }
    case 'overdue': return t.dueAt ? `срок был ${compactDayWithYear(t.dueAt)}` : 'срок прошёл';
    default: return inSprint ? 'в спринте без исполнителя' : 'начата, а исполнителя нет';
  }
}

function taskRow(t: AttentionTask, inSprint: boolean): AttentionRow {
  const [main, ...also] = t.reasons;
  const reason = main!;
  const marks: Record<AttentionReason, DevMark> = {
    returned: { label: t.returns > 1 ? `возврат ${t.returns}` : 'возврат', tone: 'danger' },
    blocked: { label: 'блокер', tone: 'warning' },
    overdue: { label: 'просрочена', tone: 'danger' },
    unassigned: { label: 'никого', tone: 'warning' },
  };
  const open: OverviewTarget = { kind: 'record', id: t.id };
  const blocker = reason === 'blocked' ? t.blockedBy[0] : undefined;
  return {
    key: `t${t.id}`, mark: marks[reason], title: t.title,
    note: join(t.key, reasonNote(t, reason, inSprint), ...also.map((r) => ALSO[r])),
    who: namesText(t.assignees.map((a) => a.name)),
    whoAvatar: t.assignees[0]?.name ?? null,
    whoAvatarId: t.assignees[0]?.id ?? null,
    whoNote: reason === 'blocked' && t.estimate != null && t.estimate > 0 ? `${pointsText(t.estimate)} под угрозой` : stepLabel({ ...t, onProdSince: null }),
    open,
    action: blocker ? { label: 'К блокеру', target: { kind: 'record', id: blocker.id } }
      : { label: reason === 'unassigned' ? 'Назначить' : 'Открыть', target: open },
  };
}

function reviewRow(m: CodeMr, tasks: ReadonlyMap<number, CodeTask>, now: number): AttentionRow {
  const task = m.taskIds.flatMap((id) => tasks.get(id) ?? [])[0];
  const build = m.build?.status === 'success' ? 'сборка зелёная' : m.build?.status === 'failed' ? 'сборка упала' : null;
  const link: OverviewTarget = { kind: 'link', href: m.url };
  return {
    key: `m${m.repoId}:${m.iid}`, mark: { label: `ревью ${elapsed(m.since, now)}`, tone: 'warning' }, title: task?.title ?? m.title,
    note: join(task ? task.taskKey ?? `AVA-${task.id}` : 'без задачи', `MR ${m.iid}`, build),
    who: m.reviewers.length ? namesText(m.reviewers) : '—',
    whoAvatar: m.reviewers[0] ?? null,
    whoNote: m.reviewers.length ? 'должен посмотреть' : 'ревьюер не назначен',
    open: task ? { kind: 'record', id: task.id } : link, action: { label: 'К запросу', target: link },
  };
}

function intakeRow(intake: NonNullable<ProjectOverview['intake']>): AttentionRow {
  const n = intake.stale;
  const target: OverviewTarget = { kind: 'screen', screen: 'intake' };
  const from = intake.staleBy.map((a) => `${a.kind === 'integration' ? 'GitLab' : a.name}: ${a.count}`).join(', ');
  return {
    key: 'intake', mark: { label: 'разбор', tone: 'neutral' },
    title: `${tasksText(n)} ${plural(n, 'лежит', 'лежат', 'лежат')} в разборе больше суток`, note: from,
    who: intake.duty ?? '—', whoAvatar: intake.duty ?? null, whoNote: intake.duty ? 'на очереди разбирать' : 'дежурный не назначен',
    open: target, action: { label: 'В разбор', target },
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
  const blind = s.unestimated > 0 ? ` Без оценки ${tasksText(s.unestimated)} — прогноз их не видит.` : '';
  if (s.points === 0) return s.tasks ? 'Задачи не оценены, прогноза нет.' : 'В спринте пока нет задач.';
  const forecast = sprintForecast(totals, sprintInfo(s), o.velocity, now);
  if (!forecast) return `${o.velocity ? 'У спринта нет даты окончания, прогноза нет.' : 'Прогноз появится, когда команда закроет первый спринт с оценками.'}${blind}`;
  if (forecast.atRisk <= 0) return `По скорости команды успеваем всё: ${pointsText(forecast.points)}.${blind}`;
  const keys = o.attention.filter((t) => t.boardId === s.boardId).slice(0, 3).map((t) => t.key);
  return `По скорости команды успеваем ${points(forecast.points)} из ${ofPoints(s.points)}. Под угрозой ${pointsText(forecast.atRisk)}${keys.length ? `, мешают ${keys.join(', ')}` : ''}.${blind}`;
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
    text: byPoints ? `${s.tasks} · ${points(s.points)} оч.` : String(s.tasks),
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
const SYSTEM: OverviewPerson = { id: null, name: 'Система', kind: 'integration' };
const WORD: Record<'review' | 'returned' | 'closed', { one: string; many: string }> = {
  review: { one: 'отправлена на проверку', many: 'На проверку отправлено' },
  returned: { one: 'возвращена в работу', many: 'Вернули в работу' },
  closed: { one: 'закрыта', many: 'Закрыто' },
};

function eventRow(e: OverviewEvent, now: number): FeedRow {
  const base = { at: e.at, by: e.by ?? SYSTEM };
  if (e.kind === 'intake') {
    return {
      ...base, key: `i${e.at}:${e.by?.id}`, title: `${e.count} ${plural(e.count, 'новая задача', 'новые задачи', 'новых задач')} в «Разборе»`,
      note: join(e.by?.name, when(e.at, now)), target: { kind: 'screen', screen: 'intake' },
    };
  }
  if (e.kind === 'update') return { ...base, key: `u${e.at}`, title: `Апдейт: ${healthLabel(e.health)}`, note: join(when(e.at, now), e.summary), target: null };
  return {
    ...base, key: `s${e.at}:${e.task.id}`, title: `${e.task.key} ${WORD[e.kind].one}`,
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
      key, at: last.at, by: last.by ?? SYSTEM, title: `${WORD[last.kind].many}: ${tasksText(tasks.length)}`, target: null,
      note: join(when(last.at, now), `${tasks.slice(0, 3).map((e) => e.task.key).join(', ')}${tasks.length > 3 ? ` и ещё ${tasks.length - 3}` : ''}`),
    }];
  });
}

export function feedRows(o: ProjectOverview, code: CodePath | null, now: number): FeedRow[] {
  const deployments: FeedRow[] = (code?.history?.items ?? []).filter((d) => now - Date.parse(d.at) < 14 * DAY).map((d) => {
    const place = code!.stages.find((s) => s.id === d.stageId)?.name ?? d.environment;
    return {
      key: `d${d.id}`, at: d.at, by: { id: null, name: 'GitLab', kind: 'integration' },
      title: `${versionOf(d).value} ${d.status === 'failed' ? 'выкладка не прошла' : d.rollback ? 'откат' : 'выложено'} · ${place}`,
      note: join(when(d.at, now), d.taskIds.length > 0 && tasksText(d.taskIds.length)), target: { kind: 'link', href: d.url },
    };
  });
  return [...folded(o.events, now), ...deployments].sort((a, b) => b.at.localeCompare(a.at));
}

/** «тимлид Иван П. · 5 человек и 2 агента» или «ответственные Иван П., Сергей С. · 5 человек». */
export function teamText(team: ProjectOverview['team']): string {
  const people = team.people ? `${team.people} ${plural(team.people, 'человек', 'человека', 'человек')}` : '';
  const agents = team.agents ? `${team.agents} ${plural(team.agents, 'агент', 'агента', 'агентов')}` : '';
  const leads = team.leads?.length ? team.leads : team.lead ? [team.lead] : [];
  const leadText = leads.length
    ? `${leads[0]!.role === 'team_lead'
      ? (leads.length > 1 ? 'тимлиды' : 'тимлид')
      : (leads.length > 1 ? 'ответственные' : 'ответственный')} ${leads.map((l) => l.name).join(', ')}`
    : null;
  return join(leadText, [people, agents].filter(Boolean).join(' и '));
}
