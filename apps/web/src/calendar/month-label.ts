// Заголовок месяца календаря: «Октябрь 2026». Intl в части браузеров отдаёт
// для { month: 'long', year } родительный падеж — «Октября 2026 г.» (жучок
// №211, п. 2), поэтому названия свои, в именительном.
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'] as const;

export function monthYearLabel(date: Date, withYear = true): string {
  const month = MONTHS[date.getMonth()] ?? '';
  return withYear ? `${month} ${date.getFullYear()}` : month;
}
