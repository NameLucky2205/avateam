/**
 * Клетка «Права на поля»: Просмотр и Ред. связаны (жучок №237).
 *
 * Было: можно было снять «Просмотр» и оставить «Ред.». Сервер убирал значение
 * поля из ответа, а карточка рисовала поле пустым и редактируемым — участник
 * вслепую перезаписывал то, чего не должен видеть. Править то, чего не видишь,
 * нельзя: снятие «Просмотр» снимает «Ред.», а включение «Ред.» включает
 * «Просмотр». Сервер нормализует так же (normalizeFieldRule, миграция 0194) —
 * здесь правило нужно, чтобы экран не показывал то, чего не сохранится.
 */
export interface FieldCell {
  canView: boolean;
  canEdit: boolean;
}

/** Новое состояние клетки после щелчка по «Просмотр» или «Ред.». Исходное не мутируется. */
export function nextFieldCell<T extends FieldCell>(
  cell: T, action: 'canView' | 'canEdit', value: boolean,
): T {
  if (action === 'canView') return { ...cell, canView: value, canEdit: value ? cell.canEdit : false };
  return { ...cell, canEdit: value, canView: value ? true : cell.canView };
}
