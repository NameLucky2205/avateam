// Чистая логика экрана «Бэклог» (GitLab #380): группы очереди, готовность к
// спринту, прогноз вехи и спринта, соседи при перестановке.
import { backlogReadiness, isBacklogReady, type BacklogReadinessKey } from '@avateam/shared';
import type { BacklogData, BacklogItem, BacklogMilestone, BacklogSprint, BacklogVelocity } from '../api';
import { intakeType } from './intake-rows';
import { t, tp } from '@/i18n';

const DAY_MS = 86_400_000;
/** Столько дней без единой правки — и задачу пора пересмотреть. */
export const STALE_DAYS = 60;

export type BacklogFilter = 'all' | 'ready' | 'no_estimate' | 'no_milestone' | 'bugs' | 'stale';

const dayStart = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Целых календарных дней между моментом и сегодня; в будущем — отрицательное. */
export function daysSince(iso: string, now: Date = new Date()): number {
  return Math.round((dayStart(now) - dayStart(new Date(iso))) / DAY_MS);
}

export function lyingFor(since: string, now: Date = new Date()): string {
  const n = Math.max(0, daysSince(since, now));
  return n === 0 ? t('в бэклоге с сегодня') : t('в бэклоге {v0} {v1}', { v0: n, v1: tp(n, ['день', 'дня', 'дней'], ['day', 'days']) });
}

/** «2,5»: очки бывают дробными, но хвост из десяти знаков никому не нужен. */
export function points(n: number): string {
  return String(Math.round(n * 10) / 10).replace('.', ',');
}
export function pointsText(n: number): string {
  const whole = Math.round(n * 10) / 10;
  return `${points(n)} ${Number.isInteger(whole) ? tp(whole, ['очко', 'очка', 'очков'], ['point', 'points']) : t('очка')}`;
}
/** «из 38 очков»: после «из» — родительный падеж. */
export function ofPoints(n: number): string {
  const whole = Math.round(n * 10) / 10;
  return `${points(n)} ${Number.isInteger(whole) ? tp(whole, ['очка', 'очков', 'очков'], ['point', 'points']) : t('очка')}`;
}
export function tasksText(n: number): string {
  return `${n} ${tp(n, ['задача', 'задачи', 'задач'], ['task', 'tasks'])}`;
}

// --- Готовность к спринту ---

export type ReadinessKey = BacklogReadinessKey;
export interface ReadinessCheck { key: ReadinessKey; label: string; ok: boolean }

/** Правило общее с сервером: по нему же «Обзор» считает готовые к спринту. */
export const readiness = (item: BacklogItem): ReadinessCheck[] => backlogReadiness(item);
export const isReady = (item: BacklogItem): boolean => isBacklogReady(item);

/** Одно слово в строке: чего не хватает в первую очередь. */
export function readinessBadge(item: BacklogItem): { label: string; tone: 'ok' | 'warn' | 'muted' } {
  const missing = new Set(readiness(item).filter((c) => !c.ok).map((c) => c.key));
  if (missing.size === 0) return { label: t('готова'), tone: 'ok' };
  if (missing.has('blockers')) return { label: t('ждёт другую задачу'), tone: 'warn' };
  if (missing.has('estimate')) return { label: t('нет оценки'), tone: 'muted' };
  if (missing.has('milestone')) return { label: t('нет вехи'), tone: 'muted' };
  return { label: missing.has('description') ? t('нет описания') : t('нет критерия'), tone: 'warn' };
}

// --- Отборы ---

export function matchesBacklogFilter(item: BacklogItem, filter: BacklogFilter, now: Date = new Date()): boolean {
  switch (filter) {
    case 'ready': return isReady(item);
    case 'no_estimate': return item.estimate == null;
    case 'no_milestone': return item.milestoneId == null;
    case 'bugs': return intakeType(item.labels)?.tone === 'bug';
    case 'stale': return daysSince(item.updatedAt, now) >= STALE_DAYS;
    default: return true;
  }
}

// --- Группы ---

export interface BacklogGroup {
  key: string;
  kind: 'milestone' | 'none';
  /** null у «Без вехи» и у вехи, которую человеку не видно. */
  milestone: BacklogMilestone | null;
  items: BacklogItem[];
}

/** Вехи по сроку, «Без вехи» — последней. Порядок строк внутри — порядок очереди. */
export function groupBacklog(items: readonly BacklogItem[], milestones: readonly BacklogMilestone[]): BacklogGroup[] {
  const byMilestone = new Map<number, BacklogItem[]>();
  const none: BacklogItem[] = [];
  for (const item of items) {
    if (item.milestoneId == null) { none.push(item); continue; }
    const list = byMilestone.get(item.milestoneId);
    if (list) list.push(item); else byMilestone.set(item.milestoneId, [item]);
  }
  const groups: BacklogGroup[] = [];
  for (const milestone of milestones) {
    const list = byMilestone.get(milestone.id);
    if (!list) continue;
    groups.push({ key: `m${milestone.id}`, kind: 'milestone', milestone, items: list });
    byMilestone.delete(milestone.id);
  }
  for (const [id, list] of byMilestone) groups.push({ key: `m${id}`, kind: 'milestone', milestone: null, items: list });
  if (none.length > 0) groups.push({ key: 'none', kind: 'none', milestone: null, items: none });
  return groups;
}

// --- Прогноз ---

export interface Forecast { text: string; tone: 'ok' | 'warn' | 'muted' }

/** Успеет ли команда всё открытое в вехе к сроку при своей средней скорости. */
export function milestoneForecast(m: BacklogMilestone, velocity: BacklogVelocity | null, now: Date = new Date()): Forecast {
  if (!m.dueAt) return { text: t('срок не задан'), tone: 'muted' };
  const left = -daysSince(m.dueAt, now);
  if (left < 0) return { text: t('срок прошёл {v0} {v1} назад', { v0: -left, v1: tp(-left, ['день', 'дня', 'дней'], ['day', 'days']) }), tone: 'warn' };
  const until = left === 0 ? t('срок сегодня') : t('до срока {v0} {v1}', { v0: left, v1: tp(left, ['день', 'дня', 'дней'], ['day', 'days']) });
  if (!velocity) return { text: until, tone: 'muted' };
  const fits = Math.floor(velocity.perDay * left);
  const ok = fits >= m.openPoints;
  // Пока часть задач без оценки, «успеваем» было бы обещанием вслепую.
  const verdict = !ok ? t('не успеваем') : m.unestimated > 0 ? t('{v0} без оценки', { v0: m.unestimated }) : t('успеваем');
  return { text: t('{v0}, войдёт ~{v1} · {v2}', { v0: until, v1: pointsText(fits), v2: verdict }), tone: !ok ? 'warn' : m.unestimated > 0 ? 'muted' : 'ok' };
}

export interface SprintFit { text: string; overload: boolean; percent: number | null }

/** Сколько набрано в спринт против средней скорости; extra — очки задачи, которую примеряем. */
export function sprintFit(sprint: BacklogSprint, velocity: BacklogVelocity | null, extra = 0): SprintFit {
  const total = sprint.points + extra;
  if (!velocity) return { text: t('набрано {v0}', { v0: pointsText(sprint.points) }), overload: false, percent: null };
  const cap = Math.round(velocity.points);
  const left = cap - total;
  return {
    text: left >= 0 ? (extra > 0 ? t('войдёт') : t('войдёт ещё {v0}', { v0: points(left) })) : t('перегруз на {v0}', { v0: points(-left) }),
    overload: left < 0,
    percent: cap > 0 ? Math.min(100, Math.round((total / cap) * 100)) : null,
  };
}

/** Рабочих дней до конца спринта, считая сегодня. Праздники не учитываются. */
export function workdaysLeft(endsOn: string | null, now: Date = new Date()): number | null {
  if (!endsOn) return null;
  const [y, m, d] = endsOn.split('-').map(Number);
  const end = new Date(y!, m! - 1, d!);
  let n = 0;
  for (const day = new Date(dayStart(now)); day <= end; day.setDate(day.getDate() + 1)) {
    if (day.getDay() !== 0 && day.getDay() !== 6) n += 1;
  }
  return n;
}

// --- Спринты ---

/** Куда берём задачу по умолчанию: ближайший запланированный спринт её доски, потом любой, потом идущий. */
export function defaultSprint(item: BacklogItem | null, sprints: readonly BacklogSprint[]): BacklogSprint | null {
  const planned = sprints.filter((s) => s.state === 'planned');
  return planned.find((s) => s.boardId === item?.boardId) ?? planned[0]
    ?? sprints.find((s) => s.boardId === item?.boardId) ?? sprints[0] ?? null;
}
export const sprintKey = (s: BacklogSprint): string => `${s.source}:${s.id}`;

/** «В спринт 25», а у спринта с другим названием — «В «Осенний рывок»». */
export function intoSprint(name: string): string {
  const own = /^спринт\s+(\S.*)$/i.exec(name.trim());
  return own ? t('В спринт {v0}', { v0: own[1] }) : t('В «{v0}»', { v0: name.trim() });
}

export function ddmm(iso: string): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (day) return `${day[3]}.${day[2]}`;
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
}
export function sprintDates(s: Pick<BacklogSprint, 'startsOn' | 'endsOn'>): string {
  if (s.startsOn && s.endsOn) return `${ddmm(s.startsOn)}–${ddmm(s.endsOn)}`;
  return s.endsOn ? t('до {v0}', { v0: ddmm(s.endsOn) }) : s.startsOn ? t('с {v0}', { v0: ddmm(s.startsOn) }) : '';
}

// --- Перестановка ---

/**
 * Соседи на новом месте. Задача без доски соседом не бывает: у неё нет ранга.
 * null — ставить не рядом с кем или место не изменится.
 */
export function neighboursAt(
  list: readonly BacklogItem[], movingId: number, targetId: number, side: 'before' | 'after',
): { afterId: number | null; beforeId: number | null } | null {
  const rest = list.filter((i) => i.id !== movingId);
  const at = rest.findIndex((i) => i.id === targetId);
  if (at < 0) return null;
  const slot = side === 'before' ? at : at + 1;
  const was = list.findIndex((i) => i.id === movingId);
  if (was === slot) return null;
  const above = rest.slice(0, slot).reverse().find((i) => i.boardId != null);
  const below = rest.slice(slot).find((i) => i.boardId != null);
  return above || below ? { afterId: above?.id ?? null, beforeId: below?.id ?? null } : null;
}

/** Та же перестановка на экране, до ответа сервера. */
export function moveLocally(
  items: readonly BacklogItem[], movingId: number, place: { afterId: number | null; beforeId: number | null },
): BacklogItem[] {
  const moving = items.find((i) => i.id === movingId);
  if (!moving) return [...items];
  const rest = items.filter((i) => i.id !== movingId);
  const before = place.beforeId == null ? -1 : rest.findIndex((i) => i.id === place.beforeId);
  const at = before >= 0 ? before : rest.findIndex((i) => i.id === place.afterId) + 1;
  return [...rest.slice(0, at), moving, ...rest.slice(at)];
}

// --- Подзаголовок ---

export function backlogSubtitle(data: BacklogData): string {
  const queue = data.items.filter((i) => i.sprintId == null);
  if (queue.length === 0) return t('Очередь пуста');
  const sum = queue.reduce((n, i) => n + (i.estimate ?? 0), 0);
  const blank = queue.filter((i) => i.estimate == null).length;
  return [
    tasksText(queue.length), pointsText(sum), ...(blank > 0 ? [t('{v0} без оценки', { v0: blank })] : []), t('сверху то, что брать первым'),
  ].join(' · ');
}

/** «готово 21 из 38 очков», а пока ни одной оценки — «готово 73 из 146 задач», как на «Спринте». */
export function sprintDone(s: Pick<BacklogSprint, 'points' | 'donePoints' | 'tasks' | 'doneTasks'>): string {
  return s.points > 0
    ? t('готово {v0} из {v1}', { v0: points(s.donePoints), v1: ofPoints(s.points) })
    : t('готово {v0} из {v1} {v2}', { v0: s.doneTasks, v1: s.tasks, v2: tp(s.tasks, ['задачи', 'задач', 'задач'], ['task', 'tasks']) });
}
