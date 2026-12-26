// Дубль справочника при создании: «такой контрагент уже есть — открыть?».
//
// Было (жучок №171): «Контрагент → Создать» с названием, которое уже есть
// (#60731), молча заводил второго — в поиске стало две одинаковые строки, а
// чистить дубли потом приходится объединением. Проверяем название и ИНН до
// создания и предлагаем открыть существующую карточку.

export interface DuplicateHit { id: number; title: string; inn: string | null }

/** Название для сравнения: без регистра, «ё», кавычек и знаков — «ООО «Ромашка»» = «ооо ромашка». */
export function normalizedTitle(value: string): string {
  return value.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Из найденного — только настоящие дубли: то же название или тот же ИНН. */
export function exactDuplicates(
  hits: ReadonlyArray<{
    id: number; title: string | null; data?: Record<string, unknown> | null; deleteRequestedAt?: string | null;
  }>,
  title: string,
  inn: string,
): DuplicateHit[] {
  const wantTitle = normalizedTitle(title);
  const wantInn = inn.replace(/\D/g, '');
  return hits.flatMap((hit) => {
    // Запись «На удаление» — тестовая или ошибочная: «открыть существующую»
    // вместо неё не предлагаем (жучок №211, п. 5).
    if (hit.deleteRequestedAt) return [];
    const hitInn = typeof hit.data?.inn === 'string' ? hit.data.inn.replace(/\D/g, '') : '';
    const sameTitle = wantTitle.length > 0 && normalizedTitle(hit.title ?? '') === wantTitle;
    const sameInn = wantInn.length >= 10 && hitInn === wantInn;
    return sameTitle || sameInn ? [{ id: hit.id, title: hit.title ?? `#${hit.id}`, inn: hitInn || null }] : [];
  });
}
