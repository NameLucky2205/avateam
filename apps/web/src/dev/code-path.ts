// «Код и выкладка» (GitLab #394): что сказать о каждом шаге и каждой строке. Чистые
// функции без Vue: сервер отдаёт факты, пороги и слова — здесь.
import type { CodeBranch, CodeBuild, CodeDeployment, CodeMr, CodePath, CodeStage, CodeTask } from '../api/dev-code';
import { pipelineTone, type GitTone } from './board-git';
import type { DevTone } from './dev-tones';
import { dayWithYear } from './dev-dates';
import { plural } from './intake-rows';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** MR без ответа дольше — «просрочено». */
export const REVIEW_LATE_MS = 3 * DAY;
/** В ветку без MR столько не было коммитов — о ней, похоже, забыли. */
export const BRANCH_STALE_MS = 7 * DAY;
/** Сборка ждёт раннера дольше — очередь стоит. */
export const QUEUE_LATE_MS = 30 * MINUTE;

const passed = (iso: string, now: number): number => Math.max(0, now - Date.parse(iso));

/** Сколько времени прошло: «12 мин», «5 ч», «3 дня». */
export function elapsed(iso: string, now: number): string {
  const ms = passed(iso, now);
  if (ms < MINUTE) return 'только что';
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} мин`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)} ч`;
  const days = Math.floor(ms / DAY);
  return `${days} ${plural(days, 'день', 'дня', 'дней')}`;
}

/** Средний срок из часов; null — считать не из чего. */
export function spanLabel(hours: number | null): string {
  if (hours === null) return 'нет данных';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} мин`;
  if (hours < 48) return `${hours.toLocaleString('ru-RU', { maximumFractionDigits: hours < 10 ? 1 : 0 })} ч`;
  return `${(hours / 24).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} дн.`;
}

/** Точное время — в подсказку к «3 дня». */
export function moment(iso: string): string {
  const d = new Date(iso);
  return `${dayWithYear(iso)}, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}

export interface Pill { label: string; tone: GitTone }

/** Строка любого списка экрана. */
export interface PathRow {
  key: string;
  title: string;
  /** Ссылка в GitLab; у строки-задачи её нет — открывается задача. */
  href: string | null;
  note: string;
  tasks: CodeTask[];
  time: string;
  timeTitle: string;
  pill: Pill | null;
  /** Чем привязать код к задаче; null — привязывать нечего или нельзя. */
  bind: { url: string; title: string } | null;
}

type Tasks = ReadonlyMap<number, CodeTask>;
const pick = (ids: readonly number[], tasks: Tasks): CodeTask[] => ids.flatMap((id) => tasks.get(id) ?? []);
const join = (...parts: Array<string | null | false | undefined>): string => parts.filter(Boolean).join(' · ');
/** Имя репозитория нужно, только когда их несколько. */
const repoName = (p: CodePath, repoId: number): string | null =>
  (p.repos.length > 1 ? p.repos.find((r) => r.id === repoId)?.name ?? null : null);
const NO_TASK: Pill = { label: 'нет задачи', tone: 'wait' };

export function branchRow(b: CodeBranch, p: CodePath, tasks: Tasks, now: number): PathRow {
  const stale = passed(b.lastPushAt, now) >= BRANCH_STALE_MS;
  const commits = `${b.moreCommits ? 'не меньше ' : ''}${b.commits} ${b.moreCommits ? 'коммитов' : plural(b.commits, 'коммит', 'коммита', 'коммитов')}`;
  return {
    key: `b${b.repoId}:${b.name}`, title: b.name, href: b.url, tasks: pick(b.taskIds, tasks),
    note: join(repoName(p, b.repoId), commits, b.author),
    time: elapsed(b.lastPushAt, now), timeTitle: `Последний push ${moment(b.lastPushAt)}. В работе с ${moment(b.since)}`,
    pill: b.orphan ? NO_TASK : stale ? { label: 'давно без правок', tone: 'wait' } : null,
    bind: b.orphan ? b.head : null,
  };
}

export function mrRow(m: CodeMr, p: CodePath, tasks: Tasks, now: number): PathRow {
  const late = m.state === 'opened' && passed(m.since, now) >= REVIEW_LATE_MS;
  const pill: Pill | null = m.state === 'merged' ? (m.orphan && !m.release ? NO_TASK : null)
    : m.build?.status === 'failed' ? { label: 'сборка упала', tone: 'bad' }
      : late ? { label: 'ждёт слишком долго', tone: 'bad' }
        : m.orphan && !m.release ? NO_TASK
          : m.state === 'draft' ? { label: 'черновик', tone: 'muted' }
            : { label: 'ждёт ревью', tone: 'info' };
  return {
    key: `m${m.repoId}:${m.iid}`, title: `!${m.iid} ${m.title}`, href: m.url, tasks: pick(m.taskIds, tasks),
    note: join(
      repoName(p, m.repoId), m.release && 'выпуск', m.orphan && !m.release && 'без задачи', `${m.source} → ${m.target}`, m.author,
      m.state !== 'merged' && m.reviewers.length > 0 && `ревью: ${m.reviewers.join(', ')}`),
    time: elapsed(m.since, now),
    timeTitle: `${m.state === 'merged' ? 'Влит' : m.state === 'draft' ? 'Черновик с' : 'На ревью с'} ${moment(m.since)}`,
    pill, bind: m.orphan && !m.release ? m.head : null,
  };
}

const BUILD_LABEL: Record<string, string> = {
  running: 'идёт', failed: 'упала', pending: 'ждёт раннера', created: 'ждёт раннера', preparing: 'готовится', waiting_for_resource: 'ждёт очереди',
};
const waitsRunner = (b: CodeBuild): boolean => !b.lost && ['created', 'pending', 'waiting_for_resource', 'preparing'].includes(b.status);
const runs = (b: CodeBuild): boolean => !b.lost && b.status === 'running';

export function buildRow(b: CodeBuild, p: CodePath, tasks: Tasks, now: number): PathRow {
  const stuck = waitsRunner(b) && passed(b.since, now) >= QUEUE_LATE_MS;
  const jobs = b.jobs.map((j) => (j.runner ? `${j.name} на ${j.runner}` : `${j.name} ждёт раннера`)).join(', ');
  return {
    key: `p${b.repoId}:${b.id}`, title: b.mrIid === null ? b.ref : `Сборка !${b.mrIid}`, href: b.url, tasks: pick(b.taskIds, tasks),
    note: join(repoName(p, b.repoId), `№ ${b.id}`, jobs, b.orphan && 'без задачи'),
    time: elapsed(b.since, now), timeTitle: `${b.status === 'failed' ? 'Упала' : 'Создана'} ${moment(b.since)}`,
    pill: b.lost ? { label: 'итог не пришёл', tone: 'muted' }
      : stuck ? { label: 'очередь стоит', tone: 'bad' }
        : { label: BUILD_LABEL[b.status] ?? b.status, tone: pipelineTone(b.status) },
    bind: null,
  };
}

/** Задача, код которой стоит на этапе и ждёт следующего. */
export function stageTaskRow(task: CodeTask, at: string, next: string | null, now: number): PathRow {
  return {
    key: `t${task.id}`, title: task.title, href: null, tasks: [task], note: next ? `ждёт этапа «${next}»` : '',
    time: elapsed(at, now), timeTitle: `Выложено ${moment(at)}`,
    pill: task.statusName ? { label: task.statusName, tone: task.open ? 'info' : 'good' } : null, bind: null,
  };
}

/** Что стоит: номер версии, если выложили тег, иначе короткий хеш. Имя ветки («test») о версии не говорит — его пишем рядом. */
export function versionOf(d: CodeDeployment): { value: string; branch: string } {
  return /^v?\d+\.\d+/.test(d.ref) ? { value: d.ref, branch: '' } : { value: d.sha.slice(0, 8), branch: d.ref && `ветка ${d.ref}` };
}

export function deploymentRow(d: CodeDeployment, p: CodePath, tasks: Tasks, now: number): PathRow {
  const stage = p.stages.find((s) => s.id === d.stageId)?.name;
  const { value, branch } = versionOf(d);
  return {
    key: `d${d.id}`, title: join(stage ?? d.environment, value), href: d.url, tasks: pick(d.taskIds, tasks),
    note: join(repoName(p, d.repoId), stage && d.environment, branch || (value === d.ref && d.sha)),
    time: elapsed(d.at, now), timeTitle: moment(d.at),
    pill: d.status === 'failed' ? { label: 'не прошла', tone: 'bad' }
      : d.rollback ? { label: 'откат', tone: 'wait' } : { label: 'выложено', tone: 'good' },
    bind: null,
  };
}

/** Тон меток кода — в тонах общей метки «Разработки» (DevTag). */
export const TAG_TONE: Readonly<Record<GitTone, DevTone>> = { good: 'success', bad: 'danger', wait: 'warning', info: 'info', muted: 'neutral' };

export interface Step {
  key: string;
  title: string;
  /** Главное число или версия; прочерк — неизвестно. */
  value: string;
  note: string;
  state: Pill;
}

const OK: Pill = { label: 'в порядке', tone: 'good' };
const EMPTY: Pill = { label: 'пусто', tone: 'muted' };
const UNKNOWN: Pill = { label: 'нет данных', tone: 'muted' };
const warn = (label: string): Pill => ({ label, tone: 'wait' });
const bad = (label: string): Pill => ({ label, tone: 'bad' });

/** Сервер отдаёт не больше двухсот строк списка: число, посчитанное по ним, — нижняя граница. */
const counted = (n: number, list: { total: number; items: readonly unknown[] }): string => `${list.total > list.items.length ? 'не меньше ' : ''}${n}`;

function branchStep(p: CodePath, now: number): Step {
  const { total, items } = p.branches;
  const orphans = items.filter((b) => b.orphan).length;
  const stale = items.filter((b) => passed(b.lastPushAt, now) >= BRANCH_STALE_MS).length;
  return {
    key: 'branches', title: 'Ветки', value: String(total),
    note: total ? join(orphans > 0 && `без задачи: ${counted(orphans, p.branches)}`, stale > 0 && `давно без правок: ${counted(stale, p.branches)}`) || 'все с задачами' : 'веток в работе нет',
    state: !total ? EMPTY : orphans || stale ? warn('внимание') : OK,
  };
}
function reviewStep(p: CodePath, now: number): Step {
  const open = p.mrs.items.filter((m) => m.state === 'opened');
  const drafts = p.mrs.items.length - open.length;
  const late = open.filter((m) => passed(m.since, now) >= REVIEW_LATE_MS).length;
  const orphans = p.mrs.items.filter((m) => m.orphan && !m.release).length;
  const longest = open.reduce<string | null>((a, m) => (a === null || m.since < a ? m.since : a), null);
  return {
    key: 'review', title: 'Ревью', value: String(p.mrs.total),
    note: !p.mrs.total ? 'никто не ждёт'
      : join(longest && `дольше всех ${elapsed(longest, now)}`, drafts > 0 && `черновиков: ${counted(drafts, p.mrs)}`, orphans > 0 && `без задачи: ${counted(orphans, p.mrs)}`),
    state: !p.mrs.total ? EMPTY : late ? bad(`просрочено: ${late}`) : orphans ? warn('внимание') : OK,
  };
}
function buildStep(p: CodePath, now: number): Step {
  const running = p.builds.items.filter(runs).length;
  const queued = p.builds.items.filter(waitsRunner);
  const failed = p.builds.items.filter((b) => b.status === 'failed').length;
  const stuck = queued.some((b) => passed(b.since, now) >= QUEUE_LATE_MS);
  return {
    key: 'builds', title: 'Сборка', value: String(running + queued.length),
    note: running + queued.length ? `идёт: ${running} · ждёт раннера: ${queued.length}` : 'сейчас ничего не собирается',
    state: failed ? bad(`упало: ${failed}`) : stuck ? warn('очередь стоит') : running + queued.length ? OK : EMPTY,
  };
}
function stageStep(s: CodeStage, last: boolean, now: number): Step {
  const standing = s.targets.flatMap((t) => t.current ?? []);
  const newest = standing.reduce<CodeDeployment | null>((a, d) => (a === null || d.at > a.at ? d : a), null);
  const failed = s.targets.some((t) => t.latest?.status === 'failed');
  const going = s.targets.some((t) => t.latest !== null && t.latest.status !== 'failed');
  const waiting = s.waiting?.total ?? 0;
  const title = s.name;
  const state = failed ? bad('выкладка не прошла') : going ? { label: 'выкладывается', tone: 'info' as const }
    : waiting ? warn(`не выложено: ${waiting}`) : newest || s.tasksTotal ? OK : UNKNOWN;
  if (!newest) {
    // Окружений в ответе нет — смотрит внешний участник; есть, но пустые — выкладок не было.
    const hidden = !s.targets.length;
    return {
      key: `stage-${s.id}`, title, value: !last && s.tasksTotal ? String(s.tasksTotal) : '—',
      note: hidden ? (last || !s.tasksTotal ? 'данных о версии нет' : 'задач ждут следующего этапа') : 'выкладок ещё не было', state,
    };
  }
  const { value, branch } = versionOf(newest);
  return {
    key: `stage-${s.id}`, title, value, state,
    note: join(branch, newest.rollback && 'откат', `стоит ${elapsed(newest.at, now)}`, !last && s.tasksTotal > 0 && `задач: ${s.tasksTotal}`),
  };
}

/** Шаги пути кода: три общих и этапы схемы выкладки проекта. */
export function pathSteps(p: CodePath, now: number): Step[] {
  return [
    branchStep(p, now), reviewStep(p, now), buildStep(p, now),
    ...p.stages.map((s, i) => stageStep(s, i === p.stages.length - 1, now)),
  ];
}

/** Номер задачи из ввода: «60408», «AVA-60408», «#60408» или ссылка на карточку. */
export function taskIdFrom(raw: string): number | null {
  const m = /^(?:#|[A-Za-z][A-Za-z0-9]{1,5}-|https?:\/\/\S+\/record\/)?(\d{1,15})$/.exec(raw.trim());
  const id = m ? Number(m[1]) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
