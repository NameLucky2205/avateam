import { zonedDateStart, zonedParts, zonedTimeToInstant } from '@avateam/shared';
import { z } from 'zod';

export const meetingRepeatSchema = z.object({
  frequency: z.enum(['daily', 'weekly', 'monthly']),
  count: z.number().int().min(2).max(12),
}).strict();

export type MeetingRepeat = z.infer<typeof meetingRepeatSchema>;
export interface MeetingDates { startAt: string; endAt: string | null }

function invalid(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}

/**
 * Даты дополнительных встреч. Двигаем местные календарные дни, чтобы время
 * не съезжало на час при переводе часов. «Весь день» уже хранится датой UTC.
 */
export function additionalMeetings(
  first: MeetingDates, allDay: boolean, zone: string, repeat: MeetingRepeat,
): MeetingDates[] {
  const { count, frequency } = meetingRepeatSchema.parse(repeat);
  const local = (iso: string) => zonedParts(new Date(iso), allDay ? 'UTC' : zone);
  const start = local(first.startAt);
  const base = Date.UTC(start.year, start.month - 1, start.day);

  function shift(iso: string, days: number): string {
    const p = local(iso);
    const date = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    if (p.year < 100 || year > 9999) invalid('Дата повторения вне допустимого диапазона');
    if (allDay) {
      try {
        zonedDateStart(zone, year, month, day);
      } catch {
        invalid('Одна из дат повторения не существует в часовом поясе календаря');
      }
      return date.toISOString();
    }
    const at = zonedTimeToInstant(zone, year, month, day, p.hour, p.minute, p.second);
    const actual = zonedParts(at, zone);
    if (actual.year !== year || actual.month !== month || actual.day !== day
      || actual.hour !== p.hour || actual.minute !== p.minute || actual.second !== p.second) {
      invalid('Из-за перевода часов время одного из повторов не существует. Выберите другое время.');
    }
    at.setUTCMilliseconds(new Date(iso).getUTCMilliseconds());
    return at.toISOString();
  }

  const result: MeetingDates[] = [];
  for (let i = 1; i < count; i++) {
    let days = frequency === 'weekly' ? 7 * i : i;
    if (frequency === 'monthly') {
      // Всегда от исходной даты. После 31 января идут 28/29 февраля и 31 марта.
      const last = new Date(Date.UTC(start.year, start.month + i, 0)).getUTCDate();
      const next = Date.UTC(start.year, start.month - 1 + i, Math.min(start.day, last));
      days = (next - base) / 86_400_000;
    }
    const startAt = shift(first.startAt, days);
    const endAt = first.endAt == null ? null : shift(first.endAt, days);
    if (endAt && Date.parse(endAt) <= Date.parse(startAt)) invalid('Окончание повтора должно быть позже начала');
    result.push({ startAt, endAt });
  }
  return result;
}
