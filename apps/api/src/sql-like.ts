// Шаблоны LIKE/ILIKE из пользовательского ввода.
//
// «%» и «_» в LIKE — подстановочные знаки, «\» — экранирование (ESCAPE по
// умолчанию в Postgres). Без экранирования поиск «%» в списке задач находил
// все задачи, а «_» — любой символ (жучок №186). Значение по-прежнему уходит
// $-параметром: экранирование не защита от инъекции, а буквальный поиск.

/** Экранировать спецсимволы LIKE: строка ищется буквально. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Шаблон «содержит»: %текст%. */
export function containsPattern(text: string): string {
  return `%${escapeLike(text)}%`;
}

/** Шаблон «начинается с»: текст%. */
export function prefixPattern(text: string): string {
  return `${escapeLike(text)}%`;
}
