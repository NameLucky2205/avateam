// «Весь день» — дата, а не момент времени.
//
// Было (GitLab #110, жучок №214): встреча «весь день» сохранялась моментом
// «00:00 в поясе календаря того, кто её создал». Сменил человек пояс (или
// открыл календарь коллега в другом поясе) — тот же момент попадал в
// предыдущие сутки: 20.10 00:00 Якутска = 19.10 18:00 Москвы, и событие
// «весь день 20.10» показывалось 19.10.
//
// Стало — как у внешних календарей (provider.ts): храним контейнер даты,
// полночь UTC этой даты, а показываем местной полночью той же даты в поясе
// того, кто смотрит. Записи, сохранённые по-старому (местная полночь), читаются
// округлением к ближайшей полуночи UTC: для поясов от −12 до +12 часов это та
// самая дата, ради которой событие создавали. Миграция данных не нужна.

import { zonedDateStart, zonedParts } from '@avateam/shared';

const DAY_MS = 86_400_000;

export interface CivilDate { year: number; month: number; day: number }

function toDate(value: Date | string): Date | null {
  const at = value instanceof Date ? value : new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * Календарная дата хранимого all-day: контейнер (полночь UTC) и прежняя
 * «местная полночь» округляются к ближайшей полуночи UTC (ровно посередине —
 * вперёд: +12 часов Камчатки даёт свою дату).
 */
export function allDayDate(stored: Date | string): CivilDate | null {
  const at = toDate(stored);
  if (!at) return null;
  const midnight = new Date(Math.floor(at.getTime() / DAY_MS + 0.5) * DAY_MS);
  return { year: midnight.getUTCFullYear(), month: midnight.getUTCMonth() + 1, day: midnight.getUTCDate() };
}

/**
 * Что хранить: полночь UTC той даты, которую человек выбрал в своём календаре.
 * Клиент присылает местную полночь в поясе календаря; если пояс сервера с ним
 * разошёлся (там не полночь), дату берём округлением — оно от пояса не зависит.
 */
export function allDayContainer(input: string, timeZone: string): string {
  const at = toDate(input);
  if (!at) return input;
  const local = zonedParts(at, timeZone);
  const date = local.hour === 0 && local.minute === 0
    ? { year: local.year, month: local.month, day: local.day }
    : allDayDate(at)!;
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).toISOString();
}

/** Что показать: начало той же даты в поясе зрителя. Несуществующие сутки (Apia 2011) — как хранится. */
export function allDayLocalStart(stored: Date | string, timeZone: string): string {
  const date = allDayDate(stored);
  if (!date) return String(stored);
  try {
    return zonedDateStart(timeZone, date.year, date.month, date.day).toISOString();
  } catch (error) {
    if (error instanceof RangeError) return new Date(stored).toISOString();
    throw error;
  }
}

/** Поля встречи для показа: all-day — местной полночью своей даты, остальное как есть. */
export function localizeAllDay<T extends { startAt: Date | string; endAt: Date | string | null; allDay: boolean }>(
  row: T, timeZone: string,
): T {
  if (!row.allDay) return row;
  return {
    ...row,
    startAt: allDayLocalStart(row.startAt, timeZone),
    endAt: row.endAt == null ? null : allDayLocalStart(row.endAt, timeZone),
  };
}
