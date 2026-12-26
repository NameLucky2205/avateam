// Скрытые поля типа: служебные и дубли, которые не надо показывать каждому.
//
// Было (жучок №113): в карточке задачи рядом стояли «Приоритет» (настоящий,
// по нему сортируют доски и списки), «Приоритет(спр)» и «Важность» — поля,
// заведённые когда-то для проверки конструктора. Человек не понимал, какое из
// трёх главное. Удалить поле нельзя: вместе с ним пропали бы значения
// (поле — это ключ в records.data).
//
// Стало: у поля есть признак options.hidden («Скрыть в карточке» в
// конструкторе полей). Скрытое пустое поле не показывается ни в карточке, ни в
// форме создания; если в записи уже есть значение — поле на виду, чтобы
// значение не пропадало молча (то же правило, что у пустых реквизитов контакта).
//
// Поле, выведенное из употребления (options.retired, isRetiredField из
// @avateam/shared), не показывается нигде и с заполненным значением: его
// заменил расчёт («Прогресс, %» проекта — 0212). Сервер и так убирает его из
// описания типа; здесь — на случай описания, полученного другим путём.
//
// Чистые функции без Vue — проверяются тестами (field-visibility.test.ts).
import { isRetiredField } from '@avateam/shared';

export interface FieldLike {
  key: string;
  options?: unknown;
}

function optionsOf(field: FieldLike): Record<string, unknown> {
  const o = field.options;
  return o && typeof o === 'object' ? (o as Record<string, unknown>) : {};
}

/** Поле помечено скрытым в конструкторе полей. */
export function isFieldHidden(field: FieldLike): boolean {
  return optionsOf(field)['hidden'] === true;
}

function isEmptyValue(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** Показывать ли поле в карточке записи с этим значением. */
export function shownInCard(field: FieldLike, value: unknown): boolean {
  if (isRetiredField(field)) return false;
  return !isFieldHidden(field) || !isEmptyValue(value);
}

/**
 * Показывать ли поле в форме создания. Обязательное скрытое поле оставляем:
 * без него сервер не создаст запись, а заполнить его будет негде.
 */
export function shownInCreateForm(field: FieldLike): boolean {
  if (isRetiredField(field)) return false;
  return !isFieldHidden(field) || optionsOf(field)['required'] === true;
}
