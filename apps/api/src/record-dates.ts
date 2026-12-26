// Дата без времени в сроке и начале записи — день в поясе организации.
//
// «2026-09-09» уходило в Postgres как есть и становилось полуночью по UTC: в
// Якутске такой срок показывался «09.09 09:00», а у части импортированных
// задач — уже следующим днём (жучок №137). Быстрое создание задачи без даты
// ставило «сегодня» тем же способом — и задача молча получала срок «сегодня
// 09:00» и после девяти утра становилась просроченной (жучок №184).
//
// Правило то же, что у срока из спринта (dev/sprint-due.ts) и у ассистента
// (ai/action-context.ts): день без времени — это весь день. Срок — 23:59
// этого дня, начало — 00:00, в часовом поясе организации. Значение с временем
// или со смещением не трогаем: его время выбрал человек.

import { zonedParts, zonedTimeToInstant } from '@avateam/shared';

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const END_OF_DAY = { hour: 23, minute: 59 } as const;
const START_OF_DAY = { hour: 0, minute: 0 } as const;

export type RecordDateKind = 'due' | 'start';

/**
 * Привести дату записи к моменту времени. undefined (поле не передано), null и
 * пустая строка возвращаются как есть — это не дата, а отсутствие правки или
 * очистка, их судьбу решает вызывающий.
 */
export function normalizeRecordDate<T extends string | null | undefined>(
  value: T, kind: RecordDateKind, timeZone: string,
): T | string {
  if (typeof value !== 'string') return value;
  const m = DATE_ONLY.exec(value.trim());
  if (!m) return value;
  const at = kind === 'due' ? END_OF_DAY : START_OF_DAY;
  const instant = zonedTimeToInstant(timeZone, Number(m[1]), Number(m[2]), Number(m[3]), at.hour, at.minute);
  return Number.isNaN(instant.getTime()) ? value : instant.toISOString();
}

/**
 * Есть ли в вводе дата без времени — то, ради чего нужен пояс организации.
 * Без неё пояс не запрашиваем: правка названия не должна ходить за настройками.
 */
export function hasDateOnly(input: { startAt?: string | null; dueAt?: string | null }): boolean {
  return [input.startAt, input.dueAt].some((v) => typeof v === 'string' && DATE_ONLY.test(v.trim()));
}

/** Копия ввода с приведёнными startAt/dueAt; остальное без изменений. */
export function withZonedDates<T extends { startAt?: string | null; dueAt?: string | null }>(
  input: T, timeZone: string,
): T {
  if (input.startAt === undefined && input.dueAt === undefined) return input;
  return {
    ...input,
    ...(input.startAt !== undefined ? { startAt: normalizeRecordDate(input.startAt, 'start', timeZone) } : {}),
    ...(input.dueAt !== undefined ? { dueAt: normalizeRecordDate(input.dueAt, 'due', timeZone) } : {}),
  };
}

/**
 * Срок, заданный датой без времени: 23:59 в поясе (normalizeRecordDate).
 * Календарь показывает такую задачу «весь день», а не «23:59» (GitLab #117, #328).
 * Полдень UTC (= 21:00 Asia/Yakutsk) и 00:00 местного времени сюда не входят:
 * это реальные времена, которые пользователь может выбрать в поле даты и времени.
 */
export function isDateOnlyDue(dueAt: Date | string, timeZone: string): boolean {
  const at = dueAt instanceof Date ? dueAt : new Date(dueAt);
  if (Number.isNaN(at.getTime())) return false;
  const p = zonedParts(at, timeZone);
  return p.hour === END_OF_DAY.hour && p.minute === END_OF_DAY.minute;
}

/**
 * Конец местного дня, в который попадает instant, — 23:59, как у срока,
 * заданного датой без времени. «Сегодня» для копии задачи и для следующей
 * копии повторяющейся задачи считается так же, как срок из формы.
 */
export function endOfZonedDay(instant: Date, timeZone: string): Date {
  const p = zonedParts(instant, timeZone);
  return zonedTimeToInstant(timeZone, p.year, p.month, p.day, END_OF_DAY.hour, END_OF_DAY.minute);
}
