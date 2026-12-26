import { zonedDateStart } from '@avateam/shared';
import type { CalendarEvent } from './model.js';
import type { ProviderEvent } from './provider.js';

/** Half-open overlap, including events that started before the visible window. */
export function overlapsWindow(event: Pick<CalendarEvent, 'startAt' | 'endAt'>, from: Date, to: Date): boolean {
  const start = new Date(event.startAt).getTime();
  if (Number.isNaN(start) || start >= to.getTime()) return false;
  if (start >= from.getTime()) return true;
  const end = event.endAt == null ? Number.NaN : new Date(event.endAt).getTime();
  return end > from.getTime();
}

/** Raw all-day values are date containers; localize only when the viewer reads. */
export function projectExternalEvents(
  events: ProviderEvent[], account: { id: number; color: string },
  from: Date, to: Date, timeZone: string,
  options: { scopedIds?: boolean; onInvalidDate?: (eventId: number) => void } = {},
): CalendarEvent[] {
  const localDate = (value: string): string => {
    const date = new Date(value);
    return zonedDateStart(timeZone, date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()).toISOString();
  };
  return events.flatMap((event): CalendarEvent[] => {
    let startAt: string;
    let endAt: string | null;
    try {
      startAt = event.allDay ? localDate(event.startAt) : event.startAt;
      endAt = event.allDay && event.endAt != null ? localDate(event.endAt) : event.endAt;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      options.onInvalidDate?.(event.id);
      return [];
    }
    if (!overlapsWindow({ startAt, endAt }, from, to)) return [];
    return [{
      id: options.scopedIds ? `ext:${account.id}:${event.id}` : `ext:${event.id}`,
      source: 'external', title: event.title, startAt, endAt, allDay: event.allDay,
      location: event.location, color: account.color, recordId: null, calendarAccountId: account.id,
    }];
  });
}
