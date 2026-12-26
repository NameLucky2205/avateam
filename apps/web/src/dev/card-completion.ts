/*
 * Кружок на карточке доски: выполнить задачу или вернуть в работу.
 *
 * Было (жучок №217, QA 19.10.2026): кружок всегда переносил карточку — в
 * «Готово» или обратно в рабочую колонку. Выключенная «Автоматизация доски»
 * («Переносить карточку в колонку статуса при смене статуса задачи») на это не
 * влияла: закрыли задачу на «Тест доске» — карточка всё равно уехала из
 * «Бэклога» в «Готово», хотя тумблер выключен и после F5.
 * Стало: при выключенном автопереносе кружок меняет только статус задачи, а
 * карточка остаётся там, где её положили, — то же, что делает «Выполнить» в
 * карточке задачи. Перенос карточки руками по-прежнему меняет статус.
 *
 * Чистые функции без Vue: проверяются тестами (card-completion.test.ts).
 */

export interface CompletionColumn {
  id: number;
  name: string;
  stage: string;
  statusKey: string | null;
}

export type CompletionStep =
  /** Перенести карточку в колонку — статус задачи станет статусом колонки. */
  | { kind: 'move'; column: CompletionColumn }
  /** Только сменить статус задачи; карточка остаётся на месте. */
  | { kind: 'status'; statusKey: string };

/** Статус выполненной задачи, если у колонки «Готово» он не задан. */
const DONE_STATUS = 'done';
/** Статус «в работе», если у рабочей колонки он не задан. */
const IN_PROGRESS_STATUS = 'in_progress';

/** Стадии, в которых карточка считается закрытой (board-closed.ts). */
const CLOSED_STAGES: ReadonlySet<string> = new Set(['done', 'cancelled']);

/**
 * Как выполнить задачу кружком. null — некуда: на доске нет колонки со
 * стадией «Готово» (подсказку, где её задать, даёт вызывающий).
 */
export function completeStep(
  columns: readonly CompletionColumn[], moveOnStatus: boolean,
): CompletionStep | null {
  const done = columns.find((c) => c.stage === 'done');
  if (!done) return null;
  if (moveOnStatus) return { kind: 'move', column: done };
  return { kind: 'status', statusKey: done.statusKey ?? DONE_STATUS };
}

/**
 * Как вернуть выполненную задачу в работу. null — некуда: нет ни рабочей
 * колонки, ни бэклога.
 *
 * При выключенном автопереносе карточка остаётся на месте, а задача получает
 * статус своей колонки — чтобы колонка и статус снова совпали. Если колонка
 * сама «закрытая» или статуса не задаёт — статус рабочей колонки.
 */
export function uncompleteStep(
  columns: readonly CompletionColumn[], moveOnStatus: boolean, currentColumnId: number | null,
): CompletionStep | null {
  const back = columns.find((c) => c.stage === 'active') ?? columns.find((c) => c.stage === 'backlog');
  if (!back) return null;
  if (moveOnStatus) return { kind: 'move', column: back };
  const current = columns.find((c) => c.id === currentColumnId);
  if (current && current.statusKey && !CLOSED_STAGES.has(current.stage)) {
    return { kind: 'status', statusKey: current.statusKey };
  }
  return { kind: 'status', statusKey: back.statusKey ?? IN_PROGRESS_STATUS };
}
