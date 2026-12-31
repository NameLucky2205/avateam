import { intlLocale } from '@/i18n';
/**
 * Доска «Вехи» (жучок №245): ход каждой вехи и всей доски — как вехи GitLab.
 *
 * Веха — карточка доски, у которой нет родителя на этой же доске. Задачи вехи —
 * её подзадачи: сервер уже считает их в карточке (subtasks / subtasksDone), в
 * том числе те, что лежат на других досках и в спринтах. Подзадача, стоящая на
 * доске вех, вехой не считается — она относится к своей вехе.
 *
 * Чистые функции: проверяются тестами без окружения.
 */
import type { BoardCard } from '../api';

export interface Milestone {
  card: BoardCard;
  /** Задач вехи закрыто (выполнены или отменены) и всего. */
  done: number;
  total: number;
  /** Ход вехи, 0–100, округлён вниз: 99,9 % — ещё не готово. */
  percent: number;
  /** Веха закрыта своим статусом. */
  complete: boolean;
  /** Срок прошёл, а веха не закрыта. */
  overdue: boolean;
  /** Задачи этой вехи, которые сами стоят на доске вех. */
  boardChildIds: number[];
}

export interface BoardMilestoneProgress {
  milestones: number;
  milestonesDone: number;
  tasks: number;
  tasksDone: number;
  percent: number;
}

const percentOf = (done: number, total: number): number =>
  total > 0 ? Math.floor((done / total) * 100) : 0;

const isClosed = (c: BoardCard): boolean => c.statusActive === false;

/** Срок раньше, без срока — в конце; дальше по названию, числа как числа («В2» раньше «В10»). */
function compareMilestones(a: Milestone, b: Milestone): number {
  const ad = a.card.dueAt ? Date.parse(a.card.dueAt) : Number.POSITIVE_INFINITY;
  const bd = b.card.dueAt ? Date.parse(b.card.dueAt) : Number.POSITIVE_INFINITY;
  if (ad !== bd) return ad < bd ? -1 : 1;
  return a.card.title.localeCompare(b.card.title, intlLocale(), { numeric: true });
}

/**
 * Вехи доски с ходом каждой, в порядке показа.
 *
 * `allBoardCards` — полный (неотфильтрованный) список карточек доски:
 * если фильтр или поиск скрыл родительскую веху, её подзадачи на этой же
 * доске не превращаются в самостоятельные вехи (GitLab #757).
 */
export function milestonesOf(
  cards: readonly BoardCard[],
  now: Date = new Date(),
  allBoardCards?: readonly BoardCard[],
): Milestone[] {
  const boardCards = allBoardCards ?? cards;
  const onBoard = new Set(boardCards.map((c) => c.id));
  const childrenOf = new Map<number, number[]>();
  for (const c of boardCards) {
    if (c.parentId == null || !onBoard.has(c.parentId)) continue;
    childrenOf.set(c.parentId, [...(childrenOf.get(c.parentId) ?? []), c.id]);
  }
  return cards
    .filter((c) => c.parentId == null || !onBoard.has(c.parentId))
    .map((card): Milestone => {
      const complete = isClosed(card);
      const total = card.subtasks;
      const done = card.subtasksDone;
      return {
        card,
        done,
        total,
        // Без задач ход вехи — её собственный статус: иначе закрытая веха
        // висела бы на нуле процентов.
        percent: total > 0 ? percentOf(done, total) : complete ? 100 : 0,
        complete,
        overdue: !complete && card.dueAt != null && Date.parse(card.dueAt) < now.getTime(),
        boardChildIds: childrenOf.get(card.id) ?? [],
      };
    })
    .sort(compareMilestones);
}

/** Сводка доски: сколько вех закрыто и сколько задач всех вех закрыто. */
export function boardMilestoneProgress(milestones: readonly Milestone[]): BoardMilestoneProgress {
  const tasks = milestones.reduce((n, m) => n + m.total, 0);
  const tasksDone = milestones.reduce((n, m) => n + m.done, 0);
  return {
    milestones: milestones.length,
    milestonesDone: milestones.filter((m) => m.complete).length,
    tasks,
    tasksDone,
    percent: percentOf(tasksDone, tasks),
  };
}
