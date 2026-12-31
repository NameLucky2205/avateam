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

import { t, zonedParts, zonedTimeToInstant } from '@avateam/shared';

const MAX_DATE_STRING_LEN = 128;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_YMD_PREFIX = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T\s](.*)$)/;
const SLASH_YMD_PREFIX = /^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:$|[T\s](.*)$)/;
const SLASH_MDY_PREFIX = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:$|[T\s](.*)$)/;
const TIME_PREFIX = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/;
const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};
const MONTH_NAME = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const WEEKDAY_PREFIX = '(?:(?:mon|tue(?:s)?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?,?\\s+)?';
const TEXT_MDY_PREFIX = new RegExp(`^${WEEKDAY_PREFIX}(${MONTH_NAME})\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})(?:$|\\s+(.*)$)`, 'i');
const TEXT_DMY_PREFIX = new RegExp(`^${WEEKDAY_PREFIX}(\\d{1,2})\\s+(${MONTH_NAME})\\.?,?\\s+(\\d{4})(?:$|\\s+(.*)$)`, 'i');
const TEXT_YMD_PREFIX = new RegExp(`^(\\d{4})\\s+(${MONTH_NAME})\\.?\\s+(\\d{1,2})(?:$|\\s+(.*)$)`, 'i');
const END_OF_DAY = { hour: 23, minute: 59 } as const;
const START_OF_DAY = { hour: 0, minute: 0 } as const;

export type RecordDateKind = 'due' | 'start';

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function isValidTimeTail(tail: string | undefined): boolean {
  if (!tail) return true;
  const m = TIME_PREFIX.exec(tail.trim());
  if (!m) return true;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = m[3] === undefined ? 0 : Number(m[3]);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;
}

/**
 * Проверить, что строковая дата существует в календаре (без молчаливого переноса
 * вроде 2026-02-31 → 2026-03-03 или "Feb 31 2026", как делает V8 Date.parse / Date.UTC).
 */
export function isValidRecordDateString(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return true;
  if (trimmed.length > MAX_DATE_STRING_LEN) return false;

  let year: number;
  let month: number;
  let day: number;
  let tail: string | undefined;

  const iso = ISO_YMD_PREFIX.exec(trimmed);
  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
    tail = iso[4];
  } else {
    const ymd = SLASH_YMD_PREFIX.exec(trimmed);
    if (ymd) {
      year = Number(ymd[1]);
      month = Number(ymd[2]);
      day = Number(ymd[3]);
      tail = ymd[4];
    } else {
      const mdy = SLASH_MDY_PREFIX.exec(trimmed);
      if (mdy) {
        year = Number(mdy[3]);
        month = Number(mdy[1]);
        day = Number(mdy[2]);
        tail = mdy[4];
      } else {
        const textMdy = TEXT_MDY_PREFIX.exec(trimmed);
        if (textMdy) {
          month = MONTHS[textMdy[1]!.toLowerCase()] ?? 0;
          day = Number(textMdy[2]);
          year = Number(textMdy[3]);
          tail = textMdy[4];
        } else {
          const textDmy = TEXT_DMY_PREFIX.exec(trimmed);
          if (textDmy) {
            day = Number(textDmy[1]);
            month = MONTHS[textDmy[2]!.toLowerCase()] ?? 0;
            year = Number(textDmy[3]);
            tail = textDmy[4];
          } else {
            const textYmd = TEXT_YMD_PREFIX.exec(trimmed);
            if (!textYmd) return false;
            year = Number(textYmd[1]);
            month = MONTHS[textYmd[2]!.toLowerCase()] ?? 0;
            day = Number(textYmd[3]);
            tail = textYmd[4];
          }
        }
      }
    }
  }

  if (!isValidCalendarDate(year, month, day)) return false;
  if (!isValidTimeTail(tail)) return false;
  return !Number.isNaN(Date.parse(trimmed));
}

function invalidDateError(): Error {
  return Object.assign(new Error(t('Некорректная дата')), { status: 400 });
}

/** Проверить startAt / dueAt и отвергнуть несуществующую календарную дату с 400. */
export function assertValidRecordDate(value: string | null | undefined): void {
  if (typeof value !== 'string') return;
  if (!isValidRecordDateString(value)) throw invalidDateError();
}

export function assertValidRecordDates(input: { startAt?: string | null; dueAt?: string | null }): void {
  assertValidRecordDate(input.startAt);
  assertValidRecordDate(input.dueAt);
}

/**
 * Привести дату записи к моменту времени. undefined (поле не передано), null и
 * пустая строка возвращаются как есть — это не дата, а отсутствие правки или
 * очистка, их судьбу решает вызывающий. Несуществующая календарная дата
 * (например, 2026-02-31) отклоняется с 400, а не переносится на следующий месяц.
 */
export function normalizeRecordDate<T extends string | null | undefined>(
  value: T, kind: RecordDateKind, timeZone: string,
): T | string {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (trimmed === '') return value;
  assertValidRecordDate(trimmed);
  const m = DATE_ONLY.exec(trimmed);
  if (!m) return value;
  const at = kind === 'due' ? END_OF_DAY : START_OF_DAY;
  const instant = zonedTimeToInstant(timeZone, Number(m[1]), Number(m[2]), Number(m[3]), at.hour, at.minute);
  return Number.isNaN(instant.getTime()) ? value : instant.toISOString();
}

/**
 * Есть ли в вводе дата без времени — то, ради чего нужен пояс организации.
 * Без неё пояс не запрашиваем: правка названия не должна ходить за настройками.
 * Заодно отсекает несуществующие календарные даты (в т.ч. со временем) до обращения к БД.
 */
export function hasDateOnly(input: { startAt?: string | null; dueAt?: string | null }): boolean {
  assertValidRecordDates(input);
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
