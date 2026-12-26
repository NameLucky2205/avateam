import { intlLocale } from '@/i18n';
/**
 * Даты раздела «Разработка»: всегда с годом и всегда по местному календарю.
 *
 * Было (аудит QA 16.10.2026, M10/M14):
 *  - сроки в отчётах печатались «16 окт.» — через полгода не понять, какой
 *    октябрь; правило владельца: без года — только сегодняшнее;
 *  - подписи недель «12.10» на 26 неделях переходили через год и путались;
 *  - конец спринта и края графика сгорания печатались сырым «2026-10-16»;
 *  - поле срока собиралось из toISOString() — это UTC, и срок 00:00–03:00 по
 *    Москве показывался предыдущим днём.
 *
 * Стало: один набор чистых функций, проверяется тестами (dev-dates.test.ts).
 */

const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Разобрать дату: «ГГГГ-ММ-ДД» — это календарный день (его нельзя гнать через
 * new Date(), он станет полуночью UTC и в западных поясах съедет на день
 * назад), всё остальное — момент времени.
 */
function parse(value: string): Date | null {
  const day = DAY_ONLY.exec(value);
  const d = day
    ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]))
    : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** «16 окт. 2026» — для сроков, концов спринтов, подписей графиков. */
export function dayWithYear(value: string | null | undefined): string {
  if (!value) return '';
  const d = parse(value);
  if (!d) return '';
  return d.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
}

/** «12.10.26» — для узких подписей (столбики недель), где полная дата не влезает. */
export function compactDayWithYear(value: string | null | undefined): string {
  if (!value) return '';
  const d = parse(value);
  if (!d) return '';
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)}`;
}

/**
 * Значение для <input type="date"> по местному календарю.
 *
 * toISOString() отдаёт UTC: срок «17 окт. 01:00 МСК» — это «16 окт. 22:00 UTC»,
 * и поле показывало 16-е. Собираем из местных getFullYear/getMonth/getDate.
 */
export function localDateInput(value: string | null | undefined): string {
  if (!value) return '';
  const d = parse(value);
  if (!d) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
