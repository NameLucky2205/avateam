import { describe, expect, it, vi } from 'vitest';
import {
  nextRecurrenceDue, nextRecurrenceRule, parseRecurrence, recurrenceAllowsNext, shiftedStart, spawnRecurringCopy,
} from './record-recurrence.js';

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
    // America/New_York: 14.03.2027 весенний переход (EST -5 → EDT -4) и 07.11.2027 осенний (EDT -4 → EST -5).
    expect(nextRecurrenceDue(
      new Date('2027-03-13T14:00:00Z'),
      DAILY,
      new Date('2027-03-13T15:00:00Z'),
      'America/New_York',
    )).toEqual(new Date('2027-03-14T13:00:00Z'));
    expect(nextRecurrenceDue(
      new Date('2027-11-06T13:00:00Z'),
      DAILY,
      new Date('2027-11-06T15:00:00Z'),
      'America/New_York',
    )).toEqual(new Date('2027-11-07T14:00:00Z'));
  });

  it('ежемесячный повтор на 29/30/31 число возвращается после февраля и в високосном году (#653)', () => {
    for (const day of [29, 30, 31]) {
      const jan = new Date(Date.UTC(2027, 0, day, 14, 59));
      const rule1 = nextRecurrenceRule({ freq: 'monthly', interval: 1 }, jan, new Date(Date.UTC(2027, 0, day, 10, 0)), TZ);
      expect(rule1.monthDay).toBe(day);
      const feb = nextRecurrenceDue(jan, { freq: 'monthly', interval: 1 }, new Date(Date.UTC(2027, 0, day, 10, 0)), TZ);
      expect(feb).toEqual(new Date('2027-02-28T14:59:00.000Z'));
      const mar = nextRecurrenceDue(feb, rule1, new Date('2027-02-28T10:00:00.000Z'), TZ);
      expect(mar).toEqual(new Date(Date.UTC(2027, 2, day, 14, 59)));
    }

    // Високосный 2028: 31 янв → 29 фев → 31 мар.
    const leapRule = nextRecurrenceRule(
      { freq: 'monthly', interval: 1 },
      new Date('2028-01-31T14:59:00Z'),
      new Date('2028-01-31T10:00:00Z'),
      TZ,
    );
    const leapFeb = nextRecurrenceDue(
      new Date('2028-01-31T14:59:00Z'),
      { freq: 'monthly', interval: 1 },
      new Date('2028-01-31T10:00:00Z'),
      TZ,
    );
    expect(leapFeb).toEqual(new Date('2028-02-29T14:59:00.000Z'));
    expect(nextRecurrenceDue(leapFeb, leapRule, new Date('2028-02-29T10:00:00Z'), TZ))
      .toEqual(new Date('2028-03-31T14:59:00.000Z'));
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

describe('повтор «от даты завершения» не закрепляет автоматически вычисленный monthDay (#531)', () => {
  it('ежемесячный повтор с fromCompletion и пустым monthDay отсчитывает каждую копию от фактического закрытия', () => {
    // 05.01.2027 12:00 Asia/Yakutsk = 2027-01-05T03:00:00Z
    const close1 = new Date('2027-01-05T03:00:00.000Z');
    const rule0 = { freq: 'monthly' as const, interval: 1, fromCompletion: true };
    const due1 = nextRecurrenceDue(null, rule0, close1, TZ);
    const rule1 = nextRecurrenceRule(rule0, null, close1, TZ);
    expect(due1.toISOString()).toBe('2027-02-05T03:00:00.000Z');
    expect(rule1.monthDay).toBeUndefined();

    // 15.02.2027 12:00 Asia/Yakutsk = 2027-02-15T03:00:00Z -> должна получиться 15.03.2027, а не 05.03.2027
    const close2 = new Date('2027-02-15T03:00:00.000Z');
    const due2 = nextRecurrenceDue(due1, rule1, close2, TZ);
    const rule2 = nextRecurrenceRule(rule1, due1, close2, TZ);
    expect(due2.toISOString()).toBe('2027-03-15T03:00:00.000Z');
    expect(rule2.monthDay).toBeUndefined();
  });

  it('ежегодный повтор с fromCompletion и пустым monthDay отсчитывает каждую копию от фактического закрытия', () => {
    const close1 = new Date('2027-01-05T03:00:00.000Z');
    const rule0 = { freq: 'yearly' as const, interval: 1, fromCompletion: true };
    const due1 = nextRecurrenceDue(null, rule0, close1, TZ);
    const rule1 = nextRecurrenceRule(rule0, null, close1, TZ);
    expect(due1.toISOString()).toBe('2028-01-05T03:00:00.000Z');
    expect(rule1.monthDay).toBeUndefined();

    const close2 = new Date('2028-03-20T03:00:00.000Z');
    const due2 = nextRecurrenceDue(due1, rule1, close2, TZ);
    expect(due2.toISOString()).toBe('2029-03-20T03:00:00.000Z');
  });

  it('явно заданный пользователем monthDay сохраняется и при fromCompletion', () => {
    const close1 = new Date('2027-01-05T03:00:00.000Z');
    const rule0 = { freq: 'monthly' as const, interval: 1, fromCompletion: true, monthDay: 10 };
    const rule1 = nextRecurrenceRule(rule0, null, close1, TZ);
    expect(rule1.monthDay).toBe(10);
    const close2 = new Date('2027-02-15T03:00:00.000Z');
    expect(nextRecurrenceDue(null, rule1, close2, TZ).toISOString()).toBe('2027-03-10T03:00:00.000Z');
  });
});

describe('spawnRecurringCopy копирует актуальную страницу record_pages (#542)', () => {
  it('переносит строку record_pages в той же транзакции и не оставляет старый _weeekDescription в data копии', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (sql.includes('WHERE recurred_from_id = $1')) return { rowCount: 0, rows: [] };
        if (sql.includes('AS "hasRecordPage"')) {
          return {
            rows: [{
              objectTypeId: 1,
              statusSetId: 2,
              title: 'Ежемесячный отчёт',
              teamId: null,
              projectId: null,
              counterpartyId: null,
              parentId: null,
              data: { _weeekDescription: '<p>Старый текст Weeek</p>', priority: 2 },
              dueAt: new Date('2027-01-05T03:00:00.000Z'),
              startAt: null,
              hasRecordPage: true,
            }],
          };
        }
        if (sql.includes('FROM statuses WHERE status_set_id=$1')) return { rows: [{ id: 10 }] };
        if (sql.includes('INSERT INTO records')) return { rows: [{ id: 501 }] };
        if (sql.includes('INSERT INTO domain_events')) return { rows: [{ id: 9001 }], rowCount: 1 };
        return { rowCount: 1, rows: [] };
      }),
    };

    const newId = await spawnRecurringCopy(
      client as never,
      1,
      500,
      { freq: 'monthly', interval: 1, fromCompletion: true },
      7,
      TZ,
      new Date('2027-01-05T03:00:00.000Z'),
    );

    expect(newId).toBe(501);
    const insertRec = calls.find((c) => c.sql.includes('INSERT INTO records'));
    const savedData = JSON.parse(String(insertRec?.params[9])) as Record<string, unknown>;
    expect(savedData).not.toHaveProperty('_weeekDescription');
    expect(savedData.priority).toBe(2);
    expect(savedData.recurrence).toEqual({ freq: 'monthly', interval: 1, fromCompletion: true });

    const copyPage = calls.find((c) => c.sql.includes('INSERT INTO record_pages'));
    expect(copyPage).toBeTruthy();
    expect(copyPage?.params).toEqual([1, 500, 501, 7]);
  });
});
