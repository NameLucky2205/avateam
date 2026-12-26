// Общие утилиты дат. Сдвиг по частоте (daily/weekly/monthly) с зажимом дня месяца —
// единый источник для повторяющихся задач (records.ts) и планировщиков (planners).

export type ShiftFreq = 'daily' | 'weekly' | 'monthly';

/**
 * Сдвинуть дату на interval единиц частоты (UTC). Для monthly день зажимается до
 * последнего дня целевого месяца (31 янв +1мес → 28/29 фев, а не 3 мар — иначе
 * setUTCMonth «перетёк» бы). interval ожидается целым ≥ 1.
 */
export function shiftDate(base: Date, freq: ShiftFreq, interval: number): Date {
  const d = new Date(base.getTime());
  if (freq === 'daily') { d.setUTCDate(d.getUTCDate() + interval); return d; }
  if (freq === 'weekly') { d.setUTCDate(d.getUTCDate() + 7 * interval); return d; }
  // monthly: зажим дня до последнего дня целевого месяца.
  const day = d.getUTCDate();
  const targetMonth = d.getUTCMonth() + interval;
  const year = d.getUTCFullYear() + Math.floor(targetMonth / 12);
  const month = ((targetMonth % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  d.setUTCFullYear(year, month, Math.min(day, lastDay));
  return d;
}
