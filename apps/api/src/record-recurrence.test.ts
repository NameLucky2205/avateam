import { describe, expect, it } from 'vitest';
import { nextRecurrenceDue, nextRecurrenceRule, parseRecurrence, recurrenceAllowsNext, shiftedStart } from './record-recurrence.js';

/**
 * Срок следующей копии повторяющейся задачи (GitLab #118): копия не должна
 * рождаться просроченной. Пояс — Якутск (UTC+9), как у организации на боевом.
 */
const TZ = 'Asia/Yakutsk';
const DAILY = { freq: 'daily', interval: 1 } as const;
/** 19.10.2026 22:20 по Якутску. */
const CLOSED_AT = new Date('2026-10-19T13:20:00.000Z');
/** Конец дня по Якутску для 2026-10-DD. */
const endOfDay = (day: number): Date => new Date(Date.UTC(2026, 9, day, 14, 59));

describe('nextRecurrenceDue', () => {
  it('выбирает несколько дней недели и учитывает интервал недель', () => {
    const monday = endOfDay(19);
    const rule = { freq: 'weekly', interval: 2, weekdays: [1, 3] } as const;
    expect(nextRecurrenceDue(monday, { ...rule, weekdays: [...rule.weekdays] }, CLOSED_AT, TZ)).toEqual(endOfDay(21));
    expect(nextRecurrenceDue(endOfDay(21), { freq: 'weekly', interval: 1, weekdays: [1, 3] },
      new Date('2026-10-21T10:00:00Z'), TZ)).toEqual(endOfDay(26));
  });

  it('повтор от закрытия отсчитывает интервал от фактического завершения', () => {
    expect(nextRecurrenceDue(endOfDay(1), { freq: 'daily', interval: 3, fromCompletion: true }, CLOSED_AT, TZ))
      .toEqual(new Date('2026-10-22T13:20:00Z'));
  });

  it('выбранное число месяца зажимается в феврале, ежегодный повтор сохраняет месяц', () => {
    expect(nextRecurrenceDue(new Date('2026-01-15T14:59:00Z'), { freq: 'monthly', interval: 1, monthDay: 31 },
      new Date('2026-01-15T10:00:00Z'), TZ)).toEqual(new Date('2026-02-28T14:59:00Z'));
    expect(nextRecurrenceDue(new Date('2024-02-29T14:59:00Z'), { freq: 'yearly', interval: 1 },
      new Date('2024-02-29T10:00:00Z'), TZ)).toEqual(new Date('2025-02-28T14:59:00Z'));
  });

  it('сохраняет местный час через переход на летнее время', () => {
    expect(nextRecurrenceDue(new Date('2026-03-28T08:00:00Z'), DAILY, new Date('2026-03-28T10:00:00Z'), 'Europe/Berlin'))
      .toEqual(new Date('2026-03-29T07:00:00Z'));
  });
  it('просроченная ежедневная задача (срок 15.10, закрыта 19.10) — копия на 20.10, а не на 16.10', () => {
    expect(nextRecurrenceDue(endOfDay(15), DAILY, CLOSED_AT, TZ)).toEqual(endOfDay(20));
  });

  it('закрыта в срок (срок сегодня) — копия на завтра', () => {
    expect(nextRecurrenceDue(endOfDay(19), DAILY, CLOSED_AT, TZ)).toEqual(endOfDay(20));
  });

  it('закрыта заранее (срок 22.10) — шаг от срока, а не от даты закрытия', () => {
    expect(nextRecurrenceDue(endOfDay(22), DAILY, CLOSED_AT, TZ)).toEqual(endOfDay(23));
  });

  it('еженедельная остаётся на своём дне недели', () => {
    // Понедельник 12.10 → понедельники 19.10 (сегодня) и 26.10: берём 26.10.
    const got = nextRecurrenceDue(endOfDay(12), { freq: 'weekly', interval: 1 }, CLOSED_AT, TZ);
    expect(got).toEqual(endOfDay(26));
  });

  it('каждые 3 дня — шагает интервалом', () => {
    // 10.10 → 13, 16, 19 (сегодня) → 22.10.
    expect(nextRecurrenceDue(endOfDay(10), { freq: 'daily', interval: 3 }, CLOSED_AT, TZ)).toEqual(endOfDay(22));
  });

  it('месячный повтор с 31-го не сползает на 28-е при догоняющих шагах', () => {
    const jan31 = new Date('2026-01-31T14:59:00.000Z');
    const got = nextRecurrenceDue(jan31, { freq: 'monthly', interval: 1 }, CLOSED_AT, TZ);
    expect(got.toISOString()).toBe('2026-10-31T14:59:00.000Z');
  });

  it('без срока — следующий период от момента закрытия', () => {
    const got = nextRecurrenceDue(null, DAILY, CLOSED_AT, TZ);
    expect(got.toISOString()).toBe('2026-10-20T13:20:00.000Z');
  });

  it('граница дня — в поясе закрывшего: в Якутске 19.10 уже наступило, когда в UTC ещё 18.10', () => {
    // 19.10 01:00 по Якутску = 18.10 16:00 UTC. Срок 19.10 (конец дня) — сегодняшний.
    const earlyMorning = new Date('2026-10-18T16:00:00.000Z');
    expect(nextRecurrenceDue(endOfDay(18), DAILY, earlyMorning, TZ)).toEqual(endOfDay(20));
  });
});

describe('shiftedStart', () => {
  it('держит ту же длительность от начала до срока', () => {
    const start = new Date('2026-10-12T00:00:00.000Z');
    const due = new Date('2026-10-14T00:00:00.000Z');
    const next = new Date('2026-10-21T00:00:00.000Z');
    expect(shiftedStart(start, due, next)?.toISOString()).toBe('2026-10-19T00:00:00.000Z');
  });

  it('без начала или срока начала у копии нет', () => {
    const next = new Date('2026-10-21T00:00:00.000Z');
    expect(shiftedStart(null, next, next)).toBeNull();
    expect(shiftedStart(next, null, next)).toBeNull();
  });
});

describe('parseRecurrence', () => {
  it('принимает daily/weekly/monthly и нормализует интервал', () => {
    expect(parseRecurrence({ recurrence: { freq: 'weekly', interval: 2.7 } })).toEqual({ freq: 'weekly', interval: 2 });
    expect(parseRecurrence({ recurrence: { freq: 'daily' } })).toEqual({ freq: 'daily', interval: 1 });
    expect(parseRecurrence({ recurrence: { freq: 'daily', interval: 0 } })).toEqual({ freq: 'daily', interval: 1 });
  });

  it('без правила или с неизвестной частотой — повтора нет', () => {
    expect(parseRecurrence({})).toBeNull();
    expect(parseRecurrence(null)).toBeNull();
    expect(parseRecurrence({ recurrence: { freq: 'invalid' } })).toBeNull();
    expect(parseRecurrence({ recurrence: 'daily' })).toBeNull();
  });
});

describe('ограничения серии повторов', () => {
  it('копия после февраля помнит исходное число и порядковый номер серии', () => {
    const rule = nextRecurrenceRule({ freq: 'monthly', interval: 1, count: 3 },
      new Date('2026-01-31T14:59:00Z'), new Date('2026-01-31T10:00:00Z'), TZ);
    expect(rule).toMatchObject({ monthDay: 31, occurrence: 2 });
    expect(nextRecurrenceDue(new Date('2026-02-28T14:59:00Z'), rule,
      new Date('2026-02-28T10:00:00Z'), TZ)).toEqual(new Date('2026-03-31T14:59:00Z'));
  });
  it('последнее появление и дата окончания не создают новую копию', () => {
    expect(recurrenceAllowsNext({ freq: 'daily', interval: 1, count: 3, occurrence: 3 }, endOfDay(20), TZ)).toBe(false);
    expect(recurrenceAllowsNext({ freq: 'daily', interval: 1, until: '2026-10-20' }, endOfDay(20), TZ)).toBe(true);
    expect(recurrenceAllowsNext({ freq: 'daily', interval: 1, until: '2026-10-20' }, endOfDay(21), TZ)).toBe(false);
  });

  it('принимает расширенное правило и отвергает испорченные ограничения', () => {
    expect(parseRecurrence({ recurrence: { freq: 'yearly', count: 4, fromCompletion: true } }))
      .toEqual({ freq: 'yearly', interval: 1, count: 4, fromCompletion: true });
    expect(parseRecurrence({ recurrence: { freq: 'weekly', weekdays: [8] } })).toBeNull();
    expect(parseRecurrence({ recurrence: { freq: 'daily', count: 0 } })).toBeNull();
    expect(parseRecurrence({ recurrence: { freq: 'daily', until: '2026-02-30' } })).toBeNull();
  });
});
