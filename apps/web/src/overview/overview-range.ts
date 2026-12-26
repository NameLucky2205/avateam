// Вычисление окна дат (dateFrom/dateTo) и гранулярности графиков по выбранному периоду.
// Локально, без сторонних date-библиотек.

import type { OverviewPeriod, ReportDateGranularity } from '../api';

/**
 * Окно графиков: моменты времени (ISO), dateTo — ИСКЛЮЧИТЕЛЬНО, как его и
 * понимает сервер (r.created_at < dateTo).
 *
 * Было (жучок №170): дни «ГГГГ-ММ-ДД» с включительным концом. Для «Сегодня»
 * получалось окно [17.10; 17.10) — пустое, и «Сделки по источникам ·
 * сегодня» писали «нет данных» при двух сделках за день; у недели выпадал
 * последний день. Ещё сервер читал дату в своём поясе (UTC), и сделка,
 * созданная в Якутске до 9 утра, уезжала во вчера. Теперь границы — полночь
 * по местному времени браузера, как у остальных подписей «Обзора».
 */
export interface DateRange {
  dateFrom: string;
  dateTo: string;
  timeZone?: string;
}

/** Начало дня (00:00 локально) как новый Date — иммутабельно. */
function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Новый Date со сдвигом на N дней — иммутабельно. */
function addDays(d: Date, days: number): Date {
  const next = new Date(d);
  next.setDate(next.getDate() + days);
  return next;
}

/** Понедельник недели для переданной даты (ISO-неделя). */
function startOfWeek(d: Date): Date {
  const day = startOfDay(d);
  const dow = day.getDay(); // 0 = вс, 1 = пн
  const diff = dow === 0 ? -6 : 1 - dow;
  return addDays(day, diff);
}

/** Окно [from; to) для выбранного периода относительно now: календарный день, неделя, месяц, квартал. */
export function rangeForPeriod(period: OverviewPeriod, now: Date = new Date()): DateRange {
  const today = startOfDay(now);
  const range = (from: Date, to: Date): DateRange => ({ dateFrom: from.toISOString(), dateTo: to.toISOString() });
  switch (period) {
    case 'week': {
      const from = startOfWeek(today);
      return range(from, addDays(from, 7));
    }
    case 'month':
      return range(new Date(today.getFullYear(), today.getMonth(), 1), new Date(today.getFullYear(), today.getMonth() + 1, 1));
    case 'quarter': {
      const q = Math.floor(today.getMonth() / 3);
      return range(new Date(today.getFullYear(), q * 3, 1), new Date(today.getFullYear(), q * 3 + 3, 1));
    }
    case 'today':
    default:
      return range(today, addDays(today, 1));
  }
}

/** Гранулярность временного графика «Продажи по времени» для периода. */
export function granularityForPeriod(period: OverviewPeriod): ReportDateGranularity {
  switch (period) {
    case 'today':
    case 'week':
      return 'day';
    case 'month':
      return 'week';
    case 'quarter':
      return 'month';
    default:
      return 'day';
  }
}
