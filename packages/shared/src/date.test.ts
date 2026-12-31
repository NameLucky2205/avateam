import { describe, expect, it } from 'vitest';
import { advanceSchedule, localDayOfMonth, shiftDate } from './date.js';
import { zonedParts } from './timezone.js';

describe('shiftDate: часовой пояс и переходы DST (#654)', () => {
  it('Asia/Yakutsk (UTC+9): ежемесячный запуск 1-го в 01:00 идёт 1 мая → 1 июн → 1 июл → 1 авг', () => {
    const tz = 'Asia/Yakutsk';
    const may1 = new Date('2027-05-01T01:00:00+09:00');
    expect(may1.toISOString()).toBe('2027-04-30T16:00:00.000Z');

    const jun1 = shiftDate(may1, 'monthly', 1, { timeZone: tz, anchorDay: 1 });
    const jul1 = shiftDate(jun1, 'monthly', 1, { timeZone: tz, anchorDay: 1 });
    const aug1 = shiftDate(jul1, 'monthly', 1, { timeZone: tz, anchorDay: 1 });

    expect(zonedParts(jun1, tz)).toEqual({ year: 2027, month: 6, day: 1, hour: 1, minute: 0, second: 0 });
    expect(zonedParts(jul1, tz)).toEqual({ year: 2027, month: 7, day: 1, hour: 1, minute: 0, second: 0 });
    expect(zonedParts(aug1, tz)).toEqual({ year: 2027, month: 8, day: 1, hour: 1, minute: 0, second: 0 });
    expect(jun1.toISOString()).toBe('2027-05-31T16:00:00.000Z');
    expect(jul1.toISOString()).toBe('2027-06-30T16:00:00.000Z');
    expect(aug1.toISOString()).toBe('2027-07-31T16:00:00.000Z');
  });

  it('Europe/Berlin: ежедневный запуск в 07:00 сохраняет местный час при весеннем и осеннем переходе DST', () => {
    const tz = 'Europe/Berlin';
    // Весна: 28.03.2027 02:00 → 03:00 (CET +1 → CEST +2)
    const mar27 = new Date('2027-03-27T07:00:00+01:00');
    const mar28 = shiftDate(mar27, 'daily', 1, { timeZone: tz });
    expect(zonedParts(mar28, tz)).toEqual({ year: 2027, month: 3, day: 28, hour: 7, minute: 0, second: 0 });
    expect(mar28.toISOString()).toBe('2027-03-28T05:00:00.000Z');

    // Осень: 31.10.2027 03:00 → 02:00 (CEST +2 → CET +1)
    const oct30 = new Date('2027-10-30T07:00:00+02:00');
    const oct31 = shiftDate(oct30, 'daily', 1, { timeZone: tz });
    expect(zonedParts(oct31, tz)).toEqual({ year: 2027, month: 10, day: 31, hour: 7, minute: 0, second: 0 });
    expect(oct31.toISOString()).toBe('2027-10-31T06:00:00.000Z');
  });

  it('America/New_York: ежедневный и еженедельный запуск сохраняют местное время через весенний и осенний DST', () => {
    const tz = 'America/New_York';
    // Весна: 14.03.2027 02:00 → 03:00 (EST -5 → EDT -4)
    const mar13 = new Date('2027-03-13T09:00:00-05:00');
    const mar14 = shiftDate(mar13, 'daily', 1, { timeZone: tz });
    expect(zonedParts(mar14, tz)).toEqual({ year: 2027, month: 3, day: 14, hour: 9, minute: 0, second: 0 });
    expect(mar14.toISOString()).toBe('2027-03-14T13:00:00.000Z');

    // Еженедельно через весенний DST
    const mar10 = new Date('2027-03-10T09:00:00-05:00');
    const mar17 = shiftDate(mar10, 'weekly', 1, { timeZone: tz });
    expect(zonedParts(mar17, tz)).toEqual({ year: 2027, month: 3, day: 17, hour: 9, minute: 0, second: 0 });
    expect(mar17.toISOString()).toBe('2027-03-17T13:00:00.000Z');

    // Осень: 07.11.2027 02:00 → 01:00 (EDT -4 → EST -5)
    const nov06 = new Date('2027-11-06T09:00:00-04:00');
    const nov07 = shiftDate(nov06, 'daily', 1, { timeZone: tz });
    expect(zonedParts(nov07, tz)).toEqual({ year: 2027, month: 11, day: 7, hour: 9, minute: 0, second: 0 });
    expect(nov07.toISOString()).toBe('2027-11-07T14:00:00.000Z');
  });

  it('сохраняет миллисекунды и откатывается к UTC при пустом или некорректном поясе', () => {
    const base = new Date('2027-05-01T10:15:30.456Z');
    expect(shiftDate(base, 'daily', 1).toISOString()).toBe('2027-05-02T10:15:30.456Z');
    expect(shiftDate(base, 'daily', 1, { timeZone: 'Mars/Olympus' }).toISOString()).toBe('2027-05-02T10:15:30.456Z');
    expect(Number.isNaN(shiftDate(new Date('invalid'), 'daily', 1).getTime())).toBe(true);
  });
});

describe('shiftDate: сохранение anchorDay для monthly (#653)', () => {
  it('31 января → 28 февраля → 31 марта → 30 апреля → 31 мая (Asia/Yakutsk 01:00)', () => {
    const tz = 'Asia/Yakutsk';
    const jan31 = new Date('2027-01-31T01:00:00+09:00');
    const anchorDay = localDayOfMonth(jan31, tz);
    expect(anchorDay).toBe(31);

    const feb = shiftDate(jan31, 'monthly', 1, { timeZone: tz, anchorDay });
    const mar = shiftDate(feb, 'monthly', 1, { timeZone: tz, anchorDay });
    const apr = shiftDate(mar, 'monthly', 1, { timeZone: tz, anchorDay });
    const may = shiftDate(apr, 'monthly', 1, { timeZone: tz, anchorDay });

    expect(zonedParts(feb, tz)).toMatchObject({ year: 2027, month: 2, day: 28, hour: 1, minute: 0 });
    expect(zonedParts(mar, tz)).toMatchObject({ year: 2027, month: 3, day: 31, hour: 1, minute: 0 });
    expect(zonedParts(apr, tz)).toMatchObject({ year: 2027, month: 4, day: 30, hour: 1, minute: 0 });
    expect(zonedParts(may, tz)).toMatchObject({ year: 2027, month: 5, day: 31, hour: 1, minute: 0 });
  });

  it('29 и 30 числа возвращаются после февраля, а в високосный 2028 зажим идёт на 29 февраля', () => {
    const tz = 'UTC';
    for (const day of [29, 30]) {
      const jan = new Date(Date.UTC(2027, 0, day, 9, 0));
      const feb = shiftDate(jan, 'monthly', 1, { timeZone: tz, anchorDay: day });
      const mar = shiftDate(feb, 'monthly', 1, { timeZone: tz, anchorDay: day });
      expect(feb.toISOString()).toBe('2027-02-28T09:00:00.000Z');
      expect(mar.toISOString()).toBe(`2027-03-${day}T09:00:00.000Z`);
    }

    const leapJan31 = new Date('2028-01-31T09:00:00Z');
    const leapFeb = shiftDate(leapJan31, 'monthly', 1, { timeZone: tz, anchorDay: 31 });
    const leapMar = shiftDate(leapFeb, 'monthly', 1, { timeZone: tz, anchorDay: 31 });
    expect(leapFeb.toISOString()).toBe('2028-02-29T09:00:00.000Z');
    expect(leapMar.toISOString()).toBe('2028-03-31T09:00:00.000Z');
  });
});

describe('advanceSchedule: догоняющий сдвиг без лавины дублей (#505)', () => {
  it('после 10-дневного простоя перешагивает прямо к ближайшему будущему слоту', () => {
    const tz = 'Asia/Yakutsk';
    const stale = new Date('2027-05-01T09:00:00+09:00');

    // До сегодняшнего слота 09:00 → ближайший слот сегодня в 09:00.
    const beforeSlot = advanceSchedule(stale, 'daily', 1, {
      now: new Date('2027-05-11T08:30:00+09:00'),
      timeZone: tz,
      minSteps: 1,
    });
    expect(zonedParts(beforeSlot, tz)).toEqual({ year: 2027, month: 5, day: 11, hour: 9, minute: 0, second: 0 });

    // После сегодняшнего слота 09:00 → завтра в 09:00.
    const afterSlot = advanceSchedule(stale, 'daily', 1, {
      now: new Date('2027-05-11T10:30:00+09:00'),
      timeZone: tz,
      minSteps: 1,
    });
    expect(zonedParts(afterSlot, tz)).toEqual({ year: 2027, month: 5, day: 12, hour: 9, minute: 0, second: 0 });
  });

  it('при minSteps=0 не трогает будущую дату, а устаревшую переносит за now', () => {
    const now = new Date('2027-05-11T10:00:00Z');
    const future = new Date('2027-05-15T09:00:00Z');
    expect(advanceSchedule(future, 'daily', 1, { now, minSteps: 0 }).toISOString()).toBe(future.toISOString());

    const exactNow = new Date('2027-05-11T10:00:00Z');
    expect(advanceSchedule(exactNow, 'daily', 1, { now, minSteps: 0 }).toISOString()).toBe('2027-05-12T10:00:00.000Z');
  });

  it('ежемесячный догоняющий сдвиг через февраль и через 10 лет сохраняет anchorDay и часовой пояс', () => {
    const tz = 'Asia/Yakutsk';
    const base = new Date('2027-01-31T01:00:00+09:00');
    const afterPause = advanceSchedule(base, 'monthly', 1, {
      now: new Date('2027-03-15T12:00:00+09:00'),
      timeZone: tz,
      anchorDay: 31,
      minSteps: 0,
    });
    expect(zonedParts(afterPause, tz)).toEqual({ year: 2027, month: 3, day: 31, hour: 1, minute: 0, second: 0 });

    // 10-летний простой (O(1) расчёт): сетка 31-го числа сохраняется.
    const decadeLater = advanceSchedule(base, 'monthly', 1, {
      now: new Date('2037-05-02T00:00:00+09:00'),
      timeZone: tz,
      anchorDay: 31,
      minSteps: 1,
    });
    expect(zonedParts(decadeLater, tz)).toEqual({ year: 2037, month: 5, day: 31, hour: 1, minute: 0, second: 0 });
  });

  it('еженедельный догоняющий сдвиг через DST сохраняет день недели и местный час', () => {
    const tz = 'Europe/Berlin';
    const base = new Date('2027-01-04T07:00:00+01:00'); // понедельник, зима
    const next = advanceSchedule(base, 'weekly', 2, {
      now: new Date('2027-04-12T10:00:00+02:00'), // понедельник, лето
      timeZone: tz,
      minSteps: 0,
    });
    expect(zonedParts(next, tz)).toEqual({ year: 2027, month: 4, day: 26, hour: 7, minute: 0, second: 0 });
    expect(next.toISOString()).toBe('2027-04-26T05:00:00.000Z');
  });
});
