/*
 * Подписи досок там, где они идут общим списком без группировки по проектам.
 *
 * Жучок №166: в «Отчётах» доски стояли в ряд — несколько «Разработка»,
 * «Менеджмент», «Бэклог», «Final», — и понять, какую выбрать, было нельзя.
 * В списке слева они разложены по проектам, а здесь проекта не было видно.
 * Одноимённым добавляем проект; если и он совпал — номер доски.
 *
 * Чистые функции без Vue: проверяются тестами (board-labels.test.ts).
 */

import { i18n, intlLocale, t } from '@/i18n';

export interface LabeledBoard {
  id: number;
  name: string;
  projectName?: string | null;
}

const NO_PROJECT = i18n('Без проекта');

const keyOf = (s: string): string => s.trim().toLocaleLowerCase(intlLocale());

/** Полное имя доски для подсказки: «Проект · Доска». */
export function boardFullName(b: LabeledBoard): string {
  return b.projectName ? `${b.projectName} · ${b.name}` : b.name;
}

/** Подписи досок: уникальные — как есть, одноимённые — с проектом, а при совпадении и его — с номером. */
export function boardLabels(boards: readonly LabeledBoard[]): Map<number, string> {
  const byName = countBy(boards, (b) => keyOf(b.name));
  const withProject = (b: LabeledBoard): string => `${b.projectName ?? t(NO_PROJECT)} · ${b.name}`;
  const byFull = countBy(boards, (b) => keyOf(withProject(b)));
  return new Map(boards.map((b) => {
    if ((byName.get(keyOf(b.name)) ?? 0) < 2) return [b.id, b.name];
    const full = withProject(b);
    return [b.id, (byFull.get(keyOf(full)) ?? 0) < 2 ? full : `${full} · №${b.id}`];
  }));
}

function countBy<T>(items: readonly T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
}
