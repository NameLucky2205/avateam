import { z } from 'zod';
import { boundedArray } from './security/bounded-array.js';
import { zonedParts, zonedTimeToInstant } from '@avateam/shared';

export const notificationChannelsSchema = z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  z.object({
    inApp: z.boolean(), telegram: z.boolean(), browser: z.boolean().optional(), email: z.boolean().optional(),
  }).strict()).refine((value) => Object.keys(value).length <= 100,
  'Слишком много типов уведомлений');
export type NotificationChannels = z.infer<typeof notificationChannelsSchema>;
export const digestTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Укажите время в формате ЧЧ:ММ');
export const digestDaysSchema = boundedArray(z.number().int().min(1).max(7), 7, { min: 1 })
  .transform((days) => [...new Set(days)].sort());

/** Последний наступивший запуск в личном поясе; повторный тик не шлёт его снова. */
export function digestDueAt(now: Date, timeZone: string, time: string, days: readonly number[], lastSent: Date | null): Date | null {
  const parts = zonedParts(now, timeZone);
  const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const weekday = day.getUTCDay() || 7;
  if (!days.includes(weekday)) return null;
  const [hour, minute] = time.split(':').map(Number);
  const due = zonedTimeToInstant(timeZone, parts.year, parts.month, parts.day, hour!, minute!);
  if (due.getTime() > now.getTime() || (lastSent && due.getTime() <= lastSent.getTime())) return null;
  return due;
}
