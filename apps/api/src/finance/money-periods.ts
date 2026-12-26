import { t } from '@avateam/shared';
// Период отчёта о деньгах — непрерывный ряд месяцев «ГГГГ-ММ», в том числе через
// границу года: «последние 12 месяцев», «ноябрь–октябрь». Месяц — единица кэша
// и колонка таблицы.

export interface MonthKey { year: number; month: number; key: string }

/** Больше двух лет в одной таблице не читается и в 1С за раз не просим. */
export const MAX_RANGE_MONTHS = 24;
/** Годы 2000–2100: Date.UTC превращает 0–99 в 1900-е, а дальше 2100 учёта нет. */
const MONTH = /^(20\d{2}|2100)-(0[1-9]|1[0-2])$/;

export const monthKey = (year: number, month: number): string => `${year}-${String(month).padStart(2, '0')}`;

export function parseMonth(value: string): { year: number; month: number } | null {
  const m = MONTH.exec(value);
  return m ? { year: Number(m[1]), month: Number(m[2]) } : null;
}

/** Месяцы от и до включительно. Неверный формат, обратный порядок и больше двух лет — ошибка. */
export function monthRange(from: string, to: string): MonthKey[] {
  const a = parseMonth(from), b = parseMonth(to);
  if (!a || !b) throw Object.assign(new Error('Период — месяцы в виде ГГГГ-ММ'), { status: 400 });
  const start = a.year * 12 + a.month - 1, end = b.year * 12 + b.month - 1;
  if (end < start) throw Object.assign(new Error('Конец периода раньше начала'), { status: 400 });
  if (end - start + 1 > MAX_RANGE_MONTHS) {
    throw Object.assign(new Error(t('Период длиннее {v0} месяцев', { v0: MAX_RANGE_MONTHS })), { status: 400 });
  }
  return Array.from({ length: end - start + 1 }, (_, i) => {
    const year = Math.floor((start + i) / 12), month = ((start + i) % 12) + 1;
    return { year, month, key: monthKey(year, month) };
  });
}

/** Последние n месяцев, последний — текущий. */
export function lastMonths(today: { year: number; month: number }, n: number): MonthKey[] {
  const end = today.year * 12 + today.month - 1;
  const first = end - n + 1;
  return monthRange(monthKey(Math.floor(first / 12), (first % 12) + 1), monthKey(today.year, today.month));
}

/** Месяц уже наступил: будущие месяцы в 1С не запрашиваем. */
export const isElapsed = (m: { year: number; month: number }, today: { year: number; month: number }): boolean =>
  m.year * 12 + m.month <= today.year * 12 + today.month;
