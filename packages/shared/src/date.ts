// Общие утилиты дат. Сдвиг по частоте (daily/weekly/monthly) в часовом поясе
// аккаунта с сохранением исходного числа месяца (anchorDay) и догоняющим
// сдвигом вперёд относительно now — единый источник для повторяющихся задач
// (record-recurrence.ts), планировщиков (planners) и рассылок отчётов.

import { DEFAULT_TIMEZONE, isValidTimezone, zonedParts, zonedTimeToInstant } from './timezone.js';

export type ShiftFreq = 'daily' | 'weekly' | 'monthly';

export interface ShiftDateOptions {
  /** Часовой пояс IANA (по умолчанию 'UTC'). Сдвиг и местное время считаются в нём. */
  timeZone?: string;
  /** Исходное число месяца (1–31) для monthly: февраль не сбивает серию на 28-е. */
  anchorDay?: number;
}

export interface AdvanceScheduleOptions extends ShiftDateOptions {
  /** Текущий момент, за который нужно перешагнуть (по умолчанию new Date()). */
  now?: Date;
  /**
   * Минимальное число шагов вперёд (по умолчанию 1).
   * - `1` (выполнение по расписанию): всегда шагнуть хотя бы на один интервал и оказаться строго после `now`.
   * - `0` (снятие с паузы): если `base` уже строго в будущем (`> now`), оставить как есть; иначе шагнуть за `now`.
   */
  minSteps?: 0 | 1;
}

function resolveTimeZone(tz?: string): string {
  const trimmed = tz?.trim();
  return trimmed && isValidTimezone(trimmed) ? trimmed : DEFAULT_TIMEZONE;
}

function validAnchorDay(anchorDay?: number): number | undefined {
  return anchorDay != null && Number.isInteger(anchorDay) && anchorDay >= 1 && anchorDay <= 31
    ? anchorDay
    : undefined;
}

/** Местное число месяца (1–31) для даты в заданном часовом поясе (по умолчанию UTC). */
export function localDayOfMonth(date: Date, timeZone?: string): number {
  return zonedParts(date, resolveTimeZone(timeZone)).day;
}

/**
 * Сдвинуть дату на `interval` единиц частоты в заданном часовом поясе (по умолчанию UTC).
 * Сохраняет местные часы/минуты/секунды (в том числе через переход на летнее время) и
 * миллисекунды. Для `monthly` день зажимается до последнего дня целевого месяца, а при
 * переданном `anchorDay` (1–31) восстанавливает исходное число месяца в более длинных
 * месяцах (31 янв → 28/29 фев → 31 мар). `interval` ожидается целым ≥ 1.
 */
export function shiftDate(
  base: Date,
  freq: ShiftFreq,
  interval: number,
  options?: ShiftDateOptions,
): Date {
  if (!Number.isFinite(base.getTime())) return new Date(NaN);
  const tz = resolveTimeZone(options?.timeZone);
  const ms = base.getUTCMilliseconds();
  const p = zonedParts(base, tz);

  let year: number;
  let month: number; // 1–12
  let day: number;

  if (freq === 'daily' || freq === 'weekly') {
    const deltaDays = freq === 'weekly' ? 7 * interval : interval;
    const cal = new Date(Date.UTC(p.year, p.month - 1, p.day + deltaDays));
    year = cal.getUTCFullYear();
    month = cal.getUTCMonth() + 1;
    day = cal.getUTCDate();
  } else {
    const anchor = validAnchorDay(options?.anchorDay) ?? p.day;
    const targetMonth = (p.month - 1) + interval;
    year = p.year + Math.floor(targetMonth / 12);
    month = ((targetMonth % 12) + 12) % 12 + 1;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    day = Math.min(anchor, lastDay);
  }

  const instant = zonedTimeToInstant(tz, year, month, day, p.hour, p.minute, p.second);
  return ms === 0 ? instant : new Date(instant.getTime() + ms);
}

/**
 * Вычислить ближайший будущий запуск по расписанию строго позже `now`,
 * сохраняя сетку исходной даты, часовой пояс и `anchorDay`.
 *
 * Защищает от «лавины» догоняющих запусков после паузы или простоя воркера:
 * вместо сдвига на один шаг от устаревшего `next_run_at` перешагивает сразу
 * к ближайшему слоту после `now` (за O(1) — без перебора тысяч шагов).
 */
export function advanceSchedule(
  base: Date,
  freq: ShiftFreq,
  interval: number,
  options?: AdvanceScheduleOptions,
): Date {
  if (!Number.isFinite(base.getTime())) return new Date(NaN);
  const now = options?.now ?? new Date();
  if (!Number.isFinite(now.getTime())) return new Date(NaN);
  const minSteps = options?.minSteps ?? 1;
  const step = Math.max(1, Math.trunc(interval));
  const tz = resolveTimeZone(options?.timeZone);

  if (minSteps === 0 && base.getTime() > now.getTime()) {
    return new Date(base.getTime());
  }

  const pBase = zonedParts(base, tz);
  const anchorDay = freq === 'monthly'
    ? (validAnchorDay(options?.anchorDay) ?? pBase.day)
    : undefined;
  const shiftOpts: ShiftDateOptions = anchorDay != null
    ? { timeZone: tz, anchorDay }
    : { timeZone: tz };

  const nowMs = now.getTime();
  let k = 1;
  if (base.getTime() <= nowMs) {
    const pNow = zonedParts(now, tz);
    if (freq === 'daily' || freq === 'weekly') {
      const baseDayNum = Math.floor(Date.UTC(pBase.year, pBase.month - 1, pBase.day) / 86_400_000);
      const nowDayNum = Math.floor(Date.UTC(pNow.year, pNow.month - 1, pNow.day) / 86_400_000);
      const diffDays = Math.max(0, nowDayNum - baseDayNum);
      const stepDays = freq === 'weekly' ? 7 * step : step;
      k = Math.max(1, Math.floor(diffDays / stepDays) - 1);
    } else {
      const diffMonths = Math.max(0, (pNow.year - pBase.year) * 12 + (pNow.month - pBase.month));
      k = Math.max(1, Math.floor(diffMonths / step) - 1);
    }
  }

  let candidate = shiftDate(base, freq, step * k, shiftOpts);
  for (let i = 0; i < 16 && candidate.getTime() <= nowMs; i += 1) {
    k += 1;
    candidate = shiftDate(base, freq, step * k, shiftOpts);
  }
  return candidate;
}
