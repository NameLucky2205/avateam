/*
 * Подсказка под полем срока в быстром создании задачи на доске (жучок №218).
 *
 * Срок задачи «Разработки» вручную не требуют (решение владельца 16.10.2026):
 * его даёт спринт — при постановке на доску с датой окончания срок становится
 * концом спринта, если пуст или позже (apps/api/src/dev/sprint-due.ts). У доски
 * без даты окончания брать срок неоткуда, и задача остаётся без срока. Форма
 * должна говорить это прямо, а не молча показывать пустую дату.
 *
 * Чистая функция без Vue: проверяется тестами (quick-card-hints.test.ts).
 */
import { dayWithYear } from './dev-dates';
import { t } from '@/i18n';

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * sprintEndsOn — последний день спринта доски (YYYY-MM-DD) или null;
 * picked — выбранная в поле дата (YYYY-MM-DD) или пустая строка.
 */
export function quickCardDueHint(sprintEndsOn: string | null, picked: string): string {
  const sprint = sprintEndsOn && DAY_ONLY.test(sprintEndsOn) ? sprintEndsOn : null;
  const chosen = picked && DAY_ONLY.test(picked) ? picked : null;
  if (!sprint) {
    return chosen
      ? t('Срок — выбранная дата, 23:59.')
      : t('Без даты — без срока: у доски нет даты окончания спринта.');
  }
  const end = dayWithYear(sprint);
  if (!chosen) return t('Без даты — срок по концу спринта: {v0}, 23:59.', { v0: end });
  // Строки YYYY-MM-DD сравниваются как даты.
  return chosen > sprint
    ? t('Позже конца спринта — срок станет {v0}, 23:59.', { v0: end })
    : t('Срок — выбранная дата, 23:59.');
}
