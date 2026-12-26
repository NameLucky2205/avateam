import { i18n, t } from '@/i18n';

// Заголовок месяца календаря: «Октябрь 2026». Intl в части браузеров отдаёт
// для { month: 'long', year } родительный падеж — «Октября 2026 г.» (жучок
// №211, п. 2), поэтому названия свои, в именительном.
const MONTHS = [
  i18n('Январь'), i18n('Февраль'), i18n('Март'), i18n('Апрель'), i18n('Май'), i18n('Июнь'),
  i18n('Июль'), i18n('Август'), i18n('Сентябрь'), i18n('Октябрь'), i18n('Ноябрь'), i18n('Декабрь'),
] as const;

export function monthYearLabel(date: Date, withYear = true): string {
  const raw = MONTHS[date.getMonth()];
  const month = raw ? t(raw) : '';
  return withYear ? `${month} ${date.getFullYear()}` : month;
}
