// Чистая логика окна «Закрыть спринт» (GitLab #405): какие задачи не закончены, что
// предложить по каждой, итог по трём направлениям. Сами решения исполняет сервер.
import { CARRY_WARN_FROM, sprintDropReasonByKey, type SprintDropReasonKey } from '@avateam/shared';
import type { Board, BoardCard, BoardSprint, SprintFacts, SprintTaskDecisionInput } from '../api';
import { intoSprint, ofPoints, points, pointsText, tasksText } from './backlog-rows';
import { boardCardKey } from './board-cards';
import type { DevTone } from './dev-tones';
import { estimateScaleOf, formatEstimate } from './estimate-scale';
import { plural } from './intake-rows';

export type CloseTo = 'sprint' | 'backlog' | 'drop';

export interface CloseChoice {
  to: CloseTo;
  reason: SprintDropReasonKey | null;
  note: string;
}

/** Что закрывают: спринт доски или доска-спринт прежнего вида (GitLab #428). recordIds null — все карточки доски. */
export type ClosingSprint = Pick<BoardSprint,
  'name' | 'goal' | 'startsOn' | 'endsOn' | 'totalTasks' | 'doneTasks' | 'totalEstimate' | 'doneEstimate' | 'retrospective'
> & { recordIds: readonly number[] | null };
/** Куда уходит незаконченное. totalEstimate null — сколько там уже взято, неизвестно. */
export type CloseTarget = Pick<BoardSprint, 'id' | 'name' | 'startsOn' | 'endsOn' | 'capacity'>
  & { totalEstimate: number | null; recordIds: readonly number[] };

export interface CloseRow {
  id: number;
  title: string;
  meta: string;
  points: number;
  badges: Array<{ key: string; label: string; tone: DevTone; hint: string }>;
  carries: number;
  openChildren: number;
  /** false — менять задачу нельзя: «Не делаем» недоступно. */
  canChange: boolean;
}

export const missedText = (n: number): string => `не успели ${n} ${plural(n, 'раз', 'раза', 'раз')}`;
export const missedHint = (n: number): string =>
  `Задача не сделана в ${n} ${plural(n, 'закрытом спринте', 'закрытых спринтах', 'закрытых спринтах')}`;

const toMap = (list: ReadonlyArray<{ recordId: number; count: number }> | undefined): Map<number, number> =>
  new Map((list ?? []).map((r) => [r.recordId, r.count]));

/** Незаконченное — как считает сервер: не в колонке «Готово», и статус ещё рабочий. Частые переносы — сверху. */
export function closeRows(
  sprint: Pick<ClosingSprint, 'recordIds'>, cards: readonly BoardCard[], board: Board, facts: SprintFacts | null,
): CloseRow[] {
  const columns = new Map(board.columns.map((c) => [c.id, c]));
  const inSprint = sprint.recordIds && new Set(sprint.recordIds);
  const carries = toMap(facts?.carries);
  const returns = toMap(facts?.returns);
  const scale = estimateScaleOf(board.estimateScale);
  return cards
    .filter((c) => (!inSprint || inSprint.has(c.id)) && columns.get(c.columnId)?.stage !== 'done' && c.statusActive !== false)
    .map((c): CloseRow => {
      const missed = carries.get(c.id) ?? 0;
      const back = returns.get(c.id) ?? 0;
      const blockers = c.blockedByCount ?? 0;
      const people = c.assignees.filter((a) => (a.role ?? 'assignee') === 'assignee').map((a) => a.name);
      const size = formatEstimate(c.estimate, scale);
      return {
        id: c.id,
        title: c.title,
        meta: [
          boardCardKey(c.seq, c.id, board.projectTaskKey),
          columns.get(c.columnId)?.name ?? c.statusName ?? '',
          size ? (scale === 'tshirt' ? size : `${size.replace('.', ',')} оч.`) : 'без оценки',
          people.join(', ') || 'без исполнителя',
        ].filter(Boolean).join(' · '),
        points: c.estimate ?? 0,
        badges: [
          ...(missed >= CARRY_WARN_FROM ? [{ key: 'missed', label: missedText(missed), tone: 'warning' as const, hint: missedHint(missed) }] : []),
          ...(back > 0 ? [{ key: 'returned', label: `возврат ${back}`, tone: 'danger' as const, hint: 'Возвращали с проверки или из закрытых' }] : []),
          ...(blockers > 0 ? [{
            key: 'blocked', tone: 'warning' as const,
            label: blockers === 1 && c.blockedByKeys?.[0] ? `блокер ${c.blockedByKeys[0]}` : `блокеров ${blockers}`,
            hint: (c.blockedByTitles ?? []).join('\n') || 'Ждёт другую задачу',
          }] : []),
        ],
        carries: missed,
        openChildren: Math.max(0, c.subtasks - c.subtasksDone),
        canChange: c.canChange !== false,
      };
    })
    .sort((a, b) => Number(b.carries >= CARRY_WARN_FROM) * b.carries - Number(a.carries >= CARRY_WARN_FROM) * a.carries);
}

/** Что предложить: задачу, которую дважды не успели, — в бэклог, остальные — дальше. */
export const suggestChoice = (row: Pick<CloseRow, 'carries'>): CloseChoice =>
  ({ to: row.carries >= CARRY_WARN_FROM ? 'backlog' : 'sprint', reason: null, note: '' });

export interface CloseTotal { to: CloseTo; title: string; value: string; hint: string; over: boolean }

export function closeTotals(
  rows: readonly CloseRow[], choices: ReadonlyMap<number, CloseChoice>,
  target: { name: string; sprint: Pick<CloseTarget, 'totalEstimate' | 'capacity' | 'recordIds'> | null; noSprintHint?: string },
): CloseTotal[] {
  const of = (to: CloseTo): CloseRow[] => rows.filter((r) => choices.get(r.id)?.to === to);
  const value = (list: readonly CloseRow[]): string => {
    const sum = list.reduce((n, r) => n + r.points, 0);
    return sum > 0 ? `${tasksText(list.length)} · ${pointsText(sum)}` : tasksText(list.length);
  };
  const already = new Set(target.sprint?.recordIds ?? []);
  const total = (target.sprint?.totalEstimate ?? 0)
    + of('sprint').filter((r) => !already.has(r.id)).reduce((n, r) => n + r.points, 0);
  const capacity = target.sprint?.capacity ?? null;
  const over = capacity != null && target.sprint?.totalEstimate !== null && total > capacity;
  return [
    {
      to: 'sprint', title: intoSprint(target.name), value: value(of('sprint')), over,
      hint: target.sprint?.totalEstimate === null ? 'добавятся к задачам доски'
        : capacity == null ? (target.sprint ? `станет ${pointsText(total)}, ёмкость не указана` : target.noSprintHint ?? 'спринт будет создан')
        : `станет ${points(total)} из ${ofPoints(capacity)} ёмкости${over ? ' — больше, чем берёт команда' : ''}`,
    },
    { to: 'backlog', title: 'В бэклог', value: value(of('backlog')), hint: 'вернутся наверх очереди', over: false },
    { to: 'drop', title: 'Не делаем', value: value(of('drop')), hint: 'в архив с причиной', over: false },
  ];
}

/** Чего не хватает, чтобы закрыть; null — можно закрывать. */
export function closeProblem(rows: readonly CloseRow[], choices: ReadonlyMap<number, CloseChoice>, newName: string | null): string | null {
  const bare = rows.filter((r) => choices.get(r.id)?.to === 'drop' && !choices.get(r.id)?.reason).length;
  if (bare > 0) return `Укажите, почему не делаем: ${tasksText(bare)}`;
  if (newName !== null && !newName.trim() && rows.some((r) => choices.get(r.id)?.to === 'sprint')) return 'Назовите новый спринт';
  return null;
}

export function closeDecisions(rows: readonly CloseRow[], choices: ReadonlyMap<number, CloseChoice>): SprintTaskDecisionInput[] {
  return rows.map((r) => {
    const c = choices.get(r.id) ?? suggestChoice(r);
    if (c.to !== 'drop') return { recordId: r.id, to: c.to };
    return {
      recordId: r.id, to: 'drop', reason: c.reason ?? 'other',
      ...(c.note.trim() ? { note: c.note.trim() } : {}),
      ...(r.openChildren > 0 ? { closeChildren: true } : {}),
    };
  });
}

/** Решение словами — для «Истории спринтов». */
export function decisionText(d: SprintTaskDecisionInput, targetName: string | null): string {
  if (d.to === 'backlog') return 'в бэклог';
  if (d.to === 'sprint') return targetName ? `в «${targetName}»` : 'в следующий спринт';
  const label = sprintDropReasonByKey(d.reason)?.label.toLowerCase() ?? 'другое';
  return `не делаем: ${d.note ? `${label}, ${d.note}` : label}`;
}
