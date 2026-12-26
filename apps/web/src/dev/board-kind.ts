import { i18n } from '@/i18n';

/** Виды доски «Разработки» — значения API (boards.kind) и подписи для человека. */
export type BoardKindValue = 'sprint' | 'standard' | 'milestones';

export const BOARD_KINDS: ReadonlyArray<{ value: BoardKindValue; label: string; hint: string }> = [
  { value: 'sprint', label: i18n('Спринт'), hint: i18n('Работа на срок: даты обязательны, по ним считаются сгорание и скорость.') },
  { value: 'standard', label: i18n('Постоянная доска'), hint: i18n('Доска без срока: задачи идут по колонкам, пока не будут сделаны.') },
  {
    value: 'milestones',
    label: i18n('Вехи'),
    hint: i18n('Каждая карточка — веха, её подзадачи — задачи вехи. Видно ход каждой вехи и всей доски.'),
  },
];

/** Вид доски из API; незнакомое значение — постоянная доска, как на сервере по умолчанию. */
export function boardKindOf(kind: string | null | undefined): BoardKindValue {
  return BOARD_KINDS.some((k) => k.value === kind) ? (kind as BoardKindValue) : 'standard';
}
