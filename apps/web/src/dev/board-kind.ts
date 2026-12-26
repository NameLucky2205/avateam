/** Виды доски «Разработки» — значения API (boards.kind) и подписи для человека. */
export type BoardKindValue = 'sprint' | 'standard' | 'milestones';

export const BOARD_KINDS: ReadonlyArray<{ value: BoardKindValue; label: string; hint: string }> = [
  { value: 'sprint', label: 'Спринт', hint: 'Работа на срок: даты обязательны, по ним считаются сгорание и скорость.' },
  { value: 'standard', label: 'Постоянная доска', hint: 'Доска без срока: задачи идут по колонкам, пока не будут сделаны.' },
  {
    value: 'milestones',
    label: 'Вехи',
    hint: 'Каждая карточка — веха, её подзадачи — задачи вехи. Видно ход каждой вехи и всей доски.',
  },
];

/** Вид доски из API; незнакомое значение — постоянная доска, как на сервере по умолчанию. */
export function boardKindOf(kind: string | null | undefined): BoardKindValue {
  return BOARD_KINDS.some((k) => k.value === kind) ? (kind as BoardKindValue) : 'standard';
}
