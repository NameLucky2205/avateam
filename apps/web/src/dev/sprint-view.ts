// Чистая логика экрана «Спринт» (GitLab #391): ход спринта, прогноз, быстрые
// отборы, чего не хватает для запуска. Правило запуска проверяет сервер
// (apps/api/src/dev/sprint-plan.ts), здесь — подсказка до отправки.
import type { BacklogVelocity, Board, BoardCard, BoardColumn, BoardSprint, SprintLateDetail } from '../api';
import { daysSince, ddmm, points, workdaysLeft } from './backlog-rows';
import { COLUMN_STAGES } from './board-columns';
import { i18n, t as tr, tp } from '@/i18n';

/** Спринт любого из двух видов: внутри постоянной доски или сама доска-спринт. */
export interface SprintInfo {
  /** null — доска-спринт прежнего образца. */
  id: number | null;
  name: string;
  goal: string;
  startsOn: string | null;
  endsOn: string | null;
  capacity: number | null;
  state: 'planned' | 'active' | 'closed';
  /** Итог завершённого: карточки после закрытия живут дальше, а итог — нет. */
  result: { points: number; donePoints: number; tasks: number; doneTasks: number } | null;
}

export type SprintMissing = 'dates' | 'goal' | 'capacity';
const MISSING_TEXT: Record<SprintMissing, string> = { dates: i18n('даты'), goal: i18n('цель'), capacity: i18n('ёмкость') };

export function sprintMissing(s: Pick<SprintInfo, 'startsOn' | 'endsOn' | 'goal' | 'capacity'>): SprintMissing[] {
  return [
    ...(s.startsOn && s.endsOn ? [] : ['dates' as const]),
    ...(s.goal.trim() ? [] : ['goal' as const]),
    ...(s.capacity ? [] : ['capacity' as const]),
  ];
}
export const missingText = (missing: readonly SprintMissing[]): string => missing.map((m) => tr(MISSING_TEXT[m])).join(', ');

/** Ёмкость из поля ввода: пусто — не задана (null), негодное — undefined. */
export function parseCapacity(raw: string | number | null | undefined): number | null | undefined {
  const text = String(raw ?? '').trim().replace(',', '.');
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 && n <= 10_000 ? n : undefined;
}

export function sprintOfList(s: BoardSprint): SprintInfo {
  return {
    id: s.id, name: s.name, goal: s.goal, startsOn: s.startsOn, endsOn: s.endsOn, capacity: s.capacity ?? null, state: s.state,
    result: s.state !== 'closed' ? null : {
      points: s.summary.totalEstimate ?? 0, donePoints: s.summary.completedEstimate ?? 0,
      tasks: s.summary.totalTasks ?? s.totalTasks, doneTasks: s.summary.completedTasks ?? s.doneTasks,
    },
  };
}

/** Доска-спринт идёт с первого дня: отдельного запуска у неё нет. */
export function sprintOfBoard(b: Board, now: Date = new Date()): SprintInfo {
  const ahead = b.startsOn != null && daysSince(`${b.startsOn}T00:00`, now) < 0;
  return {
    id: null, name: b.name, goal: b.goal ?? '', startsOn: b.startsOn, endsOn: b.endsOn, capacity: b.capacity ?? null,
    state: b.closedAt ? 'closed' : ahead ? 'planned' : 'active', result: null,
  };
}

// --- Ход спринта ---

type SprintCard = Pick<BoardCard, 'estimate' | 'statusKey' | 'statusActive' | 'columnId'>;

/** Сделано — как считает сервер: колонка «Готово» или конечный статус; отменённая — не сделана. */
export function isSprintDone(card: SprintCard, column: Pick<BoardColumn, 'stage'> | undefined): boolean {
  return card.statusKey !== 'cancelled' && (column?.stage === 'done' || card.statusActive === false || card.statusKey === 'done');
}

export interface SprintTotals {
  points: number; donePoints: number; openPoints: number;
  tasks: number; doneTasks: number;
  /** Открытые без оценки: в очках их не видно, и прогноз о них молчит. */
  unestimated: number;
}

/** Итоги складываются из карточек на экране, поэтому шапка не может с ними разойтись. */
export function sprintTotals(cards: readonly SprintCard[], columns: readonly BoardColumn[]): SprintTotals {
  const byId = new Map(columns.map((c) => [c.id, c]));
  const t: SprintTotals = { points: 0, donePoints: 0, openPoints: 0, tasks: cards.length, doneTasks: 0, unestimated: 0 };
  for (const card of cards) {
    const n = card.estimate ?? 0;
    t.points += n;
    if (isSprintDone(card, byId.get(card.columnId))) { t.doneTasks += 1; t.donePoints += n; continue; }
    if (card.statusKey === 'cancelled') continue;
    t.openPoints += n;
    if (card.estimate == null) t.unestimated += 1;
  }
  return t;
}

/** Календарных дней работы впереди, считая сегодня; у запланированного — весь спринт. */
export function sprintDaysLeft(s: Pick<SprintInfo, 'startsOn' | 'endsOn'>, now: Date = new Date()): number | null {
  if (!s.endsOn) return null;
  const toEnd = -daysSince(`${s.endsOn}T00:00`, now);
  const toStart = s.startsOn ? Math.max(0, -daysSince(`${s.startsOn}T00:00`, now)) : 0;
  return Math.max(0, toEnd - toStart + 1);
}

/**
 * Сколько очков успеем: сделанное плюс то, что команда обычно закрывает за
 * оставшиеся дни. Скорость — из «Бэклога», второй формулы нет. null — считать не из чего.
 */
export function sprintForecast(
  t: SprintTotals, s: SprintInfo, velocity: BacklogVelocity | null, now: Date = new Date(),
): { points: number; atRisk: number } | null {
  const days = sprintDaysLeft(s, now);
  if (!velocity || days == null || s.state === 'closed') return null;
  const more = Math.min(t.openPoints, Math.floor(velocity.perDay * days));
  return { points: t.donePoints + more, atRisk: t.openPoints - more };
}

export function timeLeftText(s: SprintInfo, now: Date = new Date()): string {
  if (s.state === 'closed') return tr('завершён');
  if (s.state === 'planned') return tr('ещё не начался');
  const late = s.endsOn ? daysSince(`${s.endsOn}T00:00`, now) : 0;
  if (late > 0) return tr('срок прошёл {v0} {v1} назад', { v0: late, v1: tp(late, ['день', 'дня', 'дней'], ['day', 'days']) });
  const n = workdaysLeft(s.endsOn, now);
  if (n == null) return '';
  return n === 0 ? tr('рабочих дней не осталось')
    : tr('{v0} {v1} {v2}', {
      v0: tp(n, ['остался', 'осталось', 'осталось'], ['left:', 'left:']),
      v1: n,
      v2: tp(n, ['рабочий день', 'рабочих дня', 'рабочих дней'], ['workday', 'workdays']),
    });
}

/** Вторая половина подзаголовка: даты, сколько осталось, команда. Цель рядом обрезается, они — нет. */
export function sprintTerms(s: SprintInfo, team: string | null, now: Date = new Date()): string {
  const dates = s.startsOn && s.endsOn ? `${ddmm(s.startsOn)} – ${ddmm(s.endsOn)}` : '';
  return [dates, timeLeftText(s, now), team ? tr('команда {v0}', { v0: team }) : '']
    .filter(Boolean).join(' · ');
}

export function capacityText(capacity: number, total: number): string {
  const over = total - capacity;
  return over > 0 ? tr('ёмкость {v0}, набрано больше на {v1}', { v0: points(capacity), v1: points(over) }) : tr('ёмкость {v0}', { v0: points(capacity) });
}

// --- Быстрые отборы ---

export const SPRINT_PICKS = [
  { key: 'all', label: i18n('Все') },
  { key: 'mine', label: i18n('Мои') },
  { key: 'blocked', label: i18n('Заблокированы') },
  { key: 'returned', label: i18n('Возвраты') },
  { key: 'late', label: i18n('Вне плана') },
  { key: 'unassigned', label: i18n('Без исполнителя') },
] as const;
export type SprintPick = (typeof SPRINT_PICKS)[number]['key'];

export interface PickContext {
  me: number | null;
  /** null — сервер ещё не ответил или признака у этого спринта нет: отбор не показываем. */
  returns: ReadonlyMap<number, number> | null;
  late: ReadonlySet<number> | null;
}

type PickCard = Pick<BoardCard, 'id' | 'assignees' | 'blockedByCount'>;
const assigneesOf = (c: PickCard): PickCard['assignees'] => c.assignees.filter((a) => (a.role ?? 'assignee') === 'assignee');

export function matchesPick(c: PickCard, pick: SprintPick, ctx: PickContext): boolean {
  switch (pick) {
    case 'mine': return assigneesOf(c).some((a) => a.id === ctx.me);
    case 'blocked': return (c.blockedByCount ?? 0) > 0;
    case 'returned': return (ctx.returns?.get(c.id) ?? 0) > 0;
    case 'late': return ctx.late?.has(c.id) ?? false;
    case 'unassigned': return assigneesOf(c).length === 0;
    default: return true;
  }
}

export function pickChips(cards: readonly PickCard[], ctx: PickContext): Array<{ key: SprintPick; label: string; count: number }> {
  return SPRINT_PICKS
    .filter((p) => (p.key !== 'returned' || ctx.returns) && (p.key !== 'late' || ctx.late))
    .map((p) => ({ key: p.key, label: tr(p.label), count: cards.filter((c) => matchesPick(c, p.key, ctx)).length }));
}

/** «значит: в работе · лимит 6» — что колонка значит и какой у неё предел. */
export function columnMeaning(col: Pick<BoardColumn, 'stage' | 'wipLimit'>): string {
  const raw = COLUMN_STAGES.find((s) => s.value === col.stage)?.label;
  const label = (raw ? tr(raw) : col.stage).split(' — ')[0]?.toLowerCase() ?? col.stage;
  return col.wipLimit == null
    ? tr('значит: {v0} · без лимита', { v0: label })
    : tr('значит: {v0} · лимит {v1}', { v0: label, v1: col.wipLimit });
}

/** Подсказка к метке «вне плана» на карточке: кто решил, что вытеснила, причина (GitLab #406). */
export function lateBadgeTooltip(detail: SprintLateDetail | null | undefined): string {
  if (!detail) return tr('Добавлена в спринт после его запуска');
  const parts: string[] = [tr('Добавлена в спринт после его запуска')];
  if (detail.decidedByName) parts.push(tr('решил: {v0}', { v0: detail.decidedByName }));
  if (detail.displaced.length > 0) {
    const names = detail.displaced.map((d) => `${d.key}${d.title ? ` «${d.title}»` : ''}`).join(', ');
    parts.push(tr('вытеснила: {v0}', { v0: names }));
  }
  if (detail.reason) parts.push(tr('причина: {v0}', { v0: detail.reason }));
  return parts.join(' · ');
}
