import type { CalendarEvent, CalendarInvitationDraft } from '../api';
import { zonedDateStart, zonedParts, zonedTimeToInstant } from '@avateam/shared';
import { dayKey, startOfDay, weekStart, type DayGroup } from './calendar-utils';
import { t, intlLocale } from '@/i18n';

export type CalendarMode = 'day' | 'week' | 'month' | 'year' | 'agenda';

/** Локальные сутки могут длиться 23 или 25 часов: сетка двигается по датам. */
export function addCalendarDays(date: Date, days: number): Date {
  const out = new Date(date);
  out.setDate(out.getDate() + days);
  return out;
}

export function monthDays(date: Date): Date[] {
  const from = weekStart(new Date(date.getFullYear(), date.getMonth(), 1));
  return Array.from({ length: 42 }, (_, index) => addCalendarDays(from, index));
}

export function calendarRange(date: Date, mode: CalendarMode, timeZone?: string): { from: Date; to: Date } {
  const boundary = (civil: Date): Date => timeZone
    ? zonedDateStart(timeZone, civil.getFullYear(), civil.getMonth() + 1, civil.getDate()) : civil;
  if (mode === 'year') {
    return { from: boundary(new Date(date.getFullYear(), 0, 1)), to: boundary(new Date(date.getFullYear() + 1, 0, 1)) };
  }
  if (mode === 'month') {
    const from = monthDays(date)[0]!;
    return { from: boundary(from), to: boundary(addCalendarDays(from, 42)) };
  }
  const from = mode === 'day' ? startOfDay(date) : weekStart(date);
  return { from: boundary(from), to: boundary(addCalendarDays(from, mode === 'day' ? 1 : 7)) };
}

/** 31 января → последний день февраля, а не незаметный переход в март. */
export function shiftCalendarDate(date: Date, mode: CalendarMode, delta: number): Date {
  if (mode === 'day') return addCalendarDays(date, delta);
  if (mode === 'week' || mode === 'agenda') return addCalendarDays(date, delta * 7);
  const out = new Date(date);
  const day = out.getDate();
  out.setDate(1);
  if (mode === 'year') out.setFullYear(out.getFullYear() + delta);
  else out.setMonth(out.getMonth() + delta);
  const lastDay = new Date(out.getFullYear(), out.getMonth() + 1, 0).getDate();
  out.setDate(Math.min(day, lastDay));
  return out;
}

export function localDateParts(value: Date | string, timeZone?: string): { date: string; time: string } {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return { date: '', time: '' };
  const parts = timeZone ? zonedParts(date, timeZone) : {
    year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), hour: date.getHours(), minute: date.getMinutes(),
  };
  const pad = (n: number): string => String(n).padStart(2, '0');
  return {
    date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    time: `${pad(parts.hour)}:${pad(parts.minute)}`,
  };
}

/** Пустое время не означает полночь; несуществующая дата не переносится на март. */
export function combineMeetingDate(date: string, time: string, allDay: boolean, timeZone = 'UTC'): Date | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(time.trim());
  if (!dateMatch || (!allDay && !timeMatch)) return null;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = allDay ? 0 : Number(timeMatch![1]);
  const minute = allDay ? 0 : Number(timeMatch![2]);
  if (year < 100 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  if (allDay) {
    try {
      return zonedDateStart(timeZone, year, month, day);
    } catch {
      return null;
    }
  }
  const out = zonedTimeToInstant(timeZone, year, month, day, hour, minute);
  const parts = zonedParts(out, timeZone);
  if (parts.year !== year || parts.month !== month || parts.day !== day || parts.hour !== hour || parts.minute !== minute) return null;
  return out;
}

/** Конец «весь день» в API исключительный, в диалоге показываем последний занятый день. */
export function meetingEndFields(end: Date, allDay: boolean, zone: string): { date: string; time: string } {
  if (!allDay) return localDateParts(end, zone);
  return { date: localDateParts(new Date(end.getTime() - 1), zone).date, time: '' };
}

/** Начало следующих местных суток, даже если в последних сутках не 24 часа. */
export function exclusiveAllDayEnd(lastDay: Date, zone: string): Date | null {
  const { year, month, day } = zonedParts(lastDay, zone);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  if (next.getUTCFullYear() > 9999) return null;
  try {
    return zonedDateStart(zone, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  } catch {
    return null;
  }
}

export interface InvitationFields {
  title: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  allDay: boolean;
  location: string;
}

export function invitationFields(draft: CalendarInvitationDraft, day?: Date | null, timeZone = 'UTC'): InvitationFields {
  const start = draft.startAt ? localDateParts(draft.startAt, timeZone) : { date: day ? localDateParts(day).date : '', time: '' };
  // Не выдаём некорректное окончание приглашения за встречу нулевой длительности.
  const end = draft.endAt && draft.startAt && new Date(draft.endAt).getTime() > new Date(draft.startAt).getTime()
    ? meetingEndFields(new Date(draft.endAt), draft.allDay, timeZone) : { date: '', time: '' };
  const location = draft.location || '';
  const joinUrl = draft.joinUrl || '';
  return {
    title: draft.title ?? '',
    startDate: start.date,
    startTime: draft.allDay ? '' : start.time,
    endDate: end.date,
    endTime: draft.allDay ? '' : end.time,
    allDay: draft.allDay,
    location: joinUrl && !location.includes(joinUrl) ? [location, joinUrl].filter(Boolean).join(' · ') : location || joinUrl,
  };
}

export function isSameDay(left: Date, right: Date): boolean {
  return dayKey(left) === dayKey(right);
}

/** Date-контейнер для календарной даты; это не момент времени для сохранения. */
export function calendarCivilDate(instant: Date | string, timeZone: string): Date {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  const parts = zonedParts(date, timeZone);
  return new Date(parts.year, parts.month - 1, parts.day, 12);
}

export function calendarEventDayKey(instant: string, timeZone: string): string {
  return dayKey(calendarCivilDate(instant, timeZone));
}

export function isCalendarToday(date: Date, timeZone: string): boolean {
  return isSameDay(date, calendarCivilDate(new Date(), timeZone));
}

export function formatEventTime(instant: string, timeZone: string): string {
  const date = new Date(instant);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(intlLocale(), { timeZone, hour: '2-digit', minute: '2-digit' });
}

export function moveEventToDay(instant: string, day: Date, timeZone: string): Date {
  const parts = zonedParts(new Date(instant), timeZone);
  const out = zonedTimeToInstant(timeZone, day.getFullYear(), day.getMonth() + 1, day.getDate(), parts.hour, parts.minute, parts.second);
  const moved = zonedParts(out, timeZone);
  if (moved.year !== day.getFullYear() || moved.month !== day.getMonth() + 1 || moved.day !== day.getDate()
      || moved.hour !== parts.hour || moved.minute !== parts.minute) {
    throw new Error(t('В выбранный день этого времени нет из-за перевода часов. Укажите другое время в карточке встречи.'));
  }
  return out;
}

/** Самое широкое окно сетки — високосный год. */
const MAX_EVENT_DAYS = 366;
type CalendarWindow = { from: Date; to: Date };
const MINUTES_PER_DAY = 1440;
/** Событие без конца в сетке недели занимает полчаса. */
const DEFAULT_EVENT_MINUTES = 30;

/**
 * Календарные дни события в поясе календаря — от дня начала до дня, в котором
 * оно кончается. Конец ровно в полночь следующий день не занимает (как DTEND
 * у «весь день»).
 *
 * Было (GitLab #109): событие клали в один день — по началу; встреча 20.10
 * 23:30 — 21.10 00:30 в 21.10 не показывалась вовсе.
 */
export function calendarEventDays(event: Pick<CalendarEvent, 'startAt' | 'endAt'>, timeZone: string, range?: CalendarWindow): Date[] {
  const start = Date.parse(event.startAt);
  const end = event.endAt ? Date.parse(event.endAt) : NaN;
  // Сначала пересекаем полуоткрытые интервалы, иначе лимит отрежет конец длинной встречи.
  const from = Math.max(start, range?.from.getTime() ?? -Infinity);
  const to = Math.min(end > start ? end : start + 1, range?.to.getTime() ?? Infinity);
  if (!(from < to)) return [];
  const first = calendarCivilDate(new Date(from), timeZone);
  const last = calendarCivilDate(new Date(to - 1), timeZone);
  const days: Date[] = [];
  for (let day = first; day.getTime() <= last.getTime() && days.length < MAX_EVENT_DAYS; day = addCalendarDays(day, 1)) {
    days.push(day);
  }
  return days;
}

/** Ключи дней события (dayKey) — для раскладки по клеткам сетки. */
export function calendarEventDayKeys(event: Pick<CalendarEvent, 'startAt' | 'endAt'>, timeZone: string, range?: CalendarWindow): string[] {
  return calendarEventDays(event, timeZone, range).map(dayKey);
}

/**
 * Отрезок события внутри суток day в минутах от полуночи: пришло с прошлых
 * суток — с 00:00, уходит в следующие — до 24:00.
 */
export function eventMinutesOnDay(
  event: Pick<CalendarEvent, 'startAt' | 'endAt'>, day: Date, timeZone: string,
): { startMin: number; endMin: number } {
  const key = dayKey(day);
  const start = zonedParts(new Date(event.startAt), timeZone);
  const startMin = calendarEventDayKey(event.startAt, timeZone) === key ? start.hour * 60 + start.minute : 0;
  if (!event.endAt || Number.isNaN(new Date(event.endAt).getTime())) {
    return { startMin, endMin: Math.min(MINUTES_PER_DAY, startMin + DEFAULT_EVENT_MINUTES) };
  }
  const end = zonedParts(new Date(event.endAt), timeZone);
  const endMin = calendarEventDayKey(event.endAt, timeZone) === key ? end.hour * 60 + end.minute : MINUTES_PER_DAY;
  return { startMin, endMin: Math.max(endMin, startMin) };
}

/** Начинается ли событие в этот день (а не продолжается с предыдущего). */
export function eventStartsOnDay(event: Pick<CalendarEvent, 'startAt'>, day: Date, timeZone: string): boolean {
  return calendarEventDayKey(event.startAt, timeZone) === dayKey(day);
}

/**
 * Подпись времени события в клетке дня: в день начала — время начала, в день
 * окончания — «до 00:30», в промежуточные — «весь день».
 */
export function eventTimeOnDay(event: Pick<CalendarEvent, 'startAt' | 'endAt'>, day: Date, timeZone: string): string {
  if (eventStartsOnDay(event, day, timeZone)) return formatEventTime(event.startAt, timeZone);
  if (event.endAt && calendarEventDayKey(event.endAt, timeZone) === dayKey(day)) return t('до {v0}', { v0: formatEventTime(event.endAt, timeZone) });
  return t('весь день');
}

/**
 * События по дням для повестки: событие через полночь — в каждом своём дне
 * (GitLab #109). range — окно, которое показываем: дни продолжения за его
 * краем не добавляются.
 */
export function groupCalendarEventsByDay(
  events: readonly CalendarEvent[], timeZone: string, range?: CalendarWindow,
): DayGroup[] {
  const buckets = new Map<string, { date: Date; events: CalendarEvent[] }>();
  for (const event of events) {
    for (const date of calendarEventDays(event, timeZone, range)) {
      const key = dayKey(date);
      const bucket = buckets.get(key);
      if (bucket) bucket.events.push(event);
      else buckets.set(key, { date, events: [event] });
    }
  }
  return [...buckets].map(([key, bucket]) => {
    const sorted = [...bucket.events].sort((left, right) => Number(right.allDay) - Number(left.allDay)
      || new Date(left.startAt).getTime() - new Date(right.startAt).getTime());
    return {
      key, date: bucket.date, label: bucket.date.toLocaleDateString(intlLocale(), { weekday: 'short', day: 'numeric', month: 'long' }),
      isToday: isCalendarToday(bucket.date, timeZone), events: sorted,
    };
  }).sort((left, right) => left.date.getTime() - right.date.getTime());
}
