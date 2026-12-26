// Подписи и периоды вкладок «Финансов». Месяцы — ключи ГГГГ-ММ, как в API.
// Чистые функции — проверяются тестами без браузера.

const MONTH_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MONTH_KEY = /^(20\d{2}|2100)-(0[1-9]|1[0-2])$/;

export type PeriodPreset = 'year' | 'last12' | 'prevYear';
export interface Period { from: string; to: string }

export const isMonthKey = (v: string): boolean => MONTH_KEY.test(v);
export const monthKeyOf = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

export function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split('-').map(Number);
  const total = (y ?? 0) * 12 + (m ?? 1) - 1 + delta;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** «янв 26» — для шапки таблицы. */
export function columnLabel(key: string): string {
  const [y, m] = key.split('-');
  return `${MONTH_SHORT[Number(m) - 1] ?? m} ${String(y).slice(2)}`;
}

/** «окт 2026» — для подписей и расшифровки. */
export function monthTitle(key: string): string {
  const [y, m] = key.split('-');
  return `${MONTH_SHORT[Number(m) - 1] ?? m} ${y}`;
}

/** «янв – окт 2026» внутри года, «ноя 2025 – окт 2026» через его границу. */
export function periodLabel(p: Period): string {
  if (p.from === p.to) return monthTitle(p.from);
  const [fy] = p.from.split('-'), [ty] = p.to.split('-');
  return fy === ty ? `${columnLabel(p.from).split(' ')[0]} – ${monthTitle(p.to)}` : `${monthTitle(p.from)} – ${monthTitle(p.to)}`;
}

export function presetPeriod(preset: PeriodPreset, today: Date): Period {
  const year = today.getFullYear();
  if (preset === 'year') return { from: `${year}-01`, to: `${year}-12` };
  if (preset === 'prevYear') return { from: `${year - 1}-01`, to: `${year - 1}-12` };
  const to = monthKeyOf(today);
  return { from: shiftMonth(to, -11), to };
}

/** Число месяцев периода; 0 — период неверный (конец раньше начала или не ГГГГ-ММ). */
export function periodLength(p: Period): number {
  if (!isMonthKey(p.from) || !isMonthKey(p.to)) return 0;
  const [fy, fm] = p.from.split('-').map(Number), [ty, tm] = p.to.split('-').map(Number);
  const n = ((ty ?? 0) * 12 + (tm ?? 0)) - ((fy ?? 0) * 12 + (fm ?? 0)) + 1;
  return n > 0 ? n : 0;
}

/**
 * Счёт отстал: период доходит до текущего месяца, а движения по счёту нет с
 * позапрошлого месяца и раньше — похоже, выписки сюда не приходят.
 */
export function staleHint(lastMonth: string | null, period: Period, todayKey: string): string {
  if (period.to < todayKey) return '';
  if (lastMonth === null) return 'за период движения нет';
  return lastMonth < shiftMonth(todayKey, -1) ? `движения нет с ${monthTitle(lastMonth)}` : '';
}
