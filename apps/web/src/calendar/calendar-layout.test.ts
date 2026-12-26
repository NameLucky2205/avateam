import { describe, expect, it } from 'vitest';
import type { CalendarInvitationDraft } from '../api';
import {
  calendarEventDayKey, calendarEventDayKeys, calendarRange, combineMeetingDate, eventMinutesOnDay, eventTimeOnDay, exclusiveAllDayEnd, formatEventTime,
  groupCalendarEventsByDay, invitationFields, localDateParts, monthDays, moveEventToDay, shiftCalendarDate,
} from './calendar-layout';
import type { CalendarEvent } from '../api';

const draft: CalendarInvitationDraft = {
  title: 'Созвон', startAt: null, endAt: null, allDay: false, location: null,
  joinUrl: 'https://telemost.yandex.ru/j/123', platformName: 'Телемост', fromIcs: false,
};

describe('календарь переходит между периодами без потери выбранного дня', () => {
  it('после 31 января открывает февраль, а не март', () => {
    const before = new Date(2026, 0, 31, 12);
    expect(localDateParts(shiftCalendarDate(before, 'month', 1)).date).toBe('2026-02-28');
    expect(localDateParts(before).date).toBe('2026-01-31');
  });

  it('29 февраля следующего года остаётся в феврале', () => {
    expect(localDateParts(shiftCalendarDate(new Date(2024, 1, 29), 'year', 1)).date).toBe('2025-02-28');
    expect(localDateParts(shiftCalendarDate(new Date(2026, 0, 1), 'year', -1)).date).toBe('2025-01-01');
  });

  it('неделя начинается в понедельник, месяц содержит 42 последовательных даты', () => {
    const days = monthDays(new Date(2026, 1, 15));
    expect(days).toHaveLength(42);
    expect(days[0]!.getDay()).toBe(1);
    expect(localDateParts(days[0]!).date).toBe('2026-01-26');
    expect(localDateParts(days[41]!).date).toBe('2026-03-08');
    const range = calendarRange(new Date(2026, 1, 15), 'month');
    expect(localDateParts(range.to).date).toBe('2026-03-09');
  });

  it('год запрашивает январь–декабрь, день и неделя имеют исключительную верхнюю границу', () => {
    const day = new Date(2026, 9, 6, 17, 30);
    expect(localDateParts(calendarRange(day, 'day').to).date).toBe('2026-10-07');
    expect(localDateParts(calendarRange(day, 'week').from).date).toBe('2026-10-05');
    expect(localDateParts(calendarRange(day, 'week').to).date).toBe('2026-10-12');
    expect(localDateParts(calendarRange(day, 'year').from).date).toBe('2026-01-01');
    expect(localDateParts(calendarRange(day, 'year').to).date).toBe('2027-01-01');
  });
});

describe('личный часовой пояс одинаков для сетки, формы и сохранения', () => {
  it('московский вечер становится следующим календарным днём в Якутске', () => {
    const instant = '2026-02-01T17:30:00Z';
    expect(calendarEventDayKey(instant, 'Asia/Yakutsk')).toBe('2026-1-2');
    expect(formatEventTime(instant, 'Asia/Yakutsk')).toBe('02:30');
    expect(invitationFields({ ...draft, startAt: instant }, null, 'Asia/Yakutsk')).toMatchObject({ startDate: '2026-02-02', startTime: '02:30' });
    expect(combineMeetingDate('2026-02-02', '02:30', false, 'Asia/Yakutsk')!.toISOString()).toBe(new Date(instant).toISOString());
  });

  it('границы месяца и весь день сохраняются в личном поясе', () => {
    const range = calendarRange(new Date(2026, 1, 15), 'month', 'Asia/Yakutsk');
    expect(range.from.toISOString()).toBe('2026-01-25T15:00:00.000Z');
    expect(combineMeetingDate('2026-02-02', '', true, 'Asia/Yakutsk')!.toISOString()).toBe('2026-02-01T15:00:00.000Z');
    expect(moveEventToDay('2026-02-01T17:30:00Z', new Date(2026, 1, 3), 'Asia/Yakutsk').toISOString()).toBe('2026-02-02T17:30:00.000Z');
  });

  it('не переносит несуществующее время на другой час при переходе DST', () => {
    expect(combineMeetingDate('2026-03-29', '02:30', false, 'Europe/Berlin')).toBeNull();
    expect(() => moveEventToDay('2026-03-28T01:30:00Z', new Date(2026, 2, 29), 'Europe/Berlin')).toThrow('перевода часов');
  });

  it('последний день из приглашения не теряется и не удваивается при переводе часов', () => {
    const zone = 'America/Santiago';
    const startAt = '2026-09-04T04:00:00.000Z';
    for (const [endAt, lastDay] of [
      ['2026-09-06T04:00:00.000Z', '2026-09-05'],
      ['2026-09-07T03:00:00.000Z', '2026-09-06'],
    ] as const) {
      const fields = invitationFields({ ...draft, startAt, endAt, allDay: true }, null, zone);
      expect(fields.endDate).toBe(lastDay);
      const selected = combineMeetingDate(fields.endDate, '', true, zone)!;
      expect(exclusiveAllDayEnd(selected, zone)?.toISOString()).toBe(endAt);
    }
  });

  it('весь день и его границы остаются на нужной дате при переводе часов в полночь', () => {
    const timeZone = 'America/Santiago';
    const start = combineMeetingDate('2026-09-06', '', true, timeZone)!;
    expect(start.toISOString()).toBe('2026-09-06T04:00:00.000Z');
    expect(localDateParts(start, timeZone).date).toBe('2026-09-06');
    expect(combineMeetingDate('2026-09-06', '00:00', false, timeZone)).toBeNull();
    const range = calendarRange(new Date(2026, 8, 6), 'day', timeZone);
    expect(range.from.toISOString()).toBe(start.toISOString());
    expect(range.to.toISOString()).toBe('2026-09-07T03:00:00.000Z');
    expect(combineMeetingDate('2011-12-30', '', true, 'Pacific/Apia')).toBeNull();
  });
});

describe('встреча требует настоящую дату и явное время', () => {
  it('нулевое или обратное окончание приглашения остаётся незаполненным', () => {
    const startAt = '2026-10-07T07:00:00Z';
    for (const endAt of [startAt, '2026-10-07T06:00:00Z', 'invalid']) {
      expect(invitationFields({ ...draft, startAt, endAt }, null, 'Asia/Yakutsk'))
        .toMatchObject({ startDate: '2026-10-07', startTime: '16:00', endDate: '', endTime: '' });
    }
  });
  it('сохраняет реквизиты подключения вместе со ссылкой без дублирования', () => {
    const location = `${draft.joinUrl} · Номер: 123 · ПИН: 456 · Телефон: +7 999 123-45-67`;
    expect(invitationFields({ ...draft, location }).location).toBe(location);
    expect(invitationFields({ ...draft, location: 'Переговорная, ПИН: 456' }).location)
      .toBe(`Переговорная, ПИН: 456 · ${draft.joinUrl}`);
  });

  it('ссылка без времени не превращается во встречу в полночь', () => {
    const fields = invitationFields(draft, new Date(2026, 9, 6));
    expect(fields.startDate).toBe('2026-10-06');
    expect(fields.startTime).toBe('');
    expect(fields.endDate).toBe('');
    expect(fields.location).toBe(draft.joinUrl);
    expect(combineMeetingDate(fields.startDate, fields.startTime, fields.allDay)).toBeNull();
  });

  it('дата тоже остаётся пустой, если приглашение и выбранный день её не задают', () => {
    expect(invitationFields(draft).startDate).toBe('');
  });

  it('не принимает 31 апреля, 29 февраля обычного года и несуществующее время', () => {
    expect(combineMeetingDate('2026-04-31', '10:00', false)).toBeNull();
    expect(combineMeetingDate('2026-02-29', '10:00', false)).toBeNull();
    expect(combineMeetingDate('2026-10-06', '24:00', false)).toBeNull();
    expect(combineMeetingDate('2026-10-06', '10:60', false)).toBeNull();
    expect(localDateParts(combineMeetingDate('2024-02-29', '10:30', false)!, 'UTC').time).toBe('10:30');
  });

  it('весь день — явный выбор, для которого время необязательно', () => {
    expect(localDateParts(combineMeetingDate('2026-10-06', '', true)!, 'UTC').time).toBe('00:00');
    const parsed = invitationFields({ ...draft, startAt: '2026-10-06T14:30:00Z', endAt: '2026-10-06T15:00:00Z' });
    expect(parsed.startDate).toBe('2026-10-06');
    expect(parsed.startTime).toBe('14:30');
    expect(parsed.endTime).toBe('15:00');
  });
});

describe('событие через полночь — в обоих днях (GitLab #109)', () => {
  const ZONE = 'Asia/Yakutsk';
  // 20.10.2026 23:30 — 21.10.2026 00:30 по Якутску.
  const meeting: CalendarEvent = {
    id: 'meeting:1', source: 'meeting', title: 'QA-TEST D K-05 через полночь',
    startAt: '2026-10-20T14:30:00.000Z', endAt: '2026-10-20T15:30:00.000Z',
    allDay: false, location: null, color: null, recordId: null, calendarAccountId: null,
  };
  const day20 = new Date(2026, 9, 20, 12);
  const day21 = new Date(2026, 9, 21, 12);

  it('занимает 20.10 и 21.10', () => {
    expect(calendarEventDayKeys(meeting, ZONE)).toEqual(['2026-9-20', '2026-9-21']);
  });

  it('в неделе: 23:30–24:00 в первый день и 00:00–00:30 во второй', () => {
    expect(eventMinutesOnDay(meeting, day20, ZONE)).toEqual({ startMin: 23 * 60 + 30, endMin: 1440 });
    expect(eventMinutesOnDay(meeting, day21, ZONE)).toEqual({ startMin: 0, endMin: 30 });
  });

  it('в месяце: «23:30» в день начала и «до 00:30» в день окончания', () => {
    expect(eventTimeOnDay(meeting, day20, ZONE)).toBe('23:30');
    expect(eventTimeOnDay(meeting, day21, ZONE)).toBe('до 00:30');
  });

  it('конец ровно в полночь следующий день не занимает; без конца — один день', () => {
    expect(calendarEventDayKeys({ ...meeting, endAt: '2026-10-20T15:00:00.000Z' }, ZONE)).toEqual(['2026-9-20']);
    expect(calendarEventDayKeys({ ...meeting, endAt: null }, ZONE)).toEqual(['2026-9-20']);
    // «Весь день» 20.10: конец — полночь 21.10 (исключительно).
    const allDay: CalendarEvent = { ...meeting, allDay: true, startAt: '2026-10-19T15:00:00.000Z', endAt: '2026-10-20T15:00:00.000Z' };
    expect(calendarEventDayKeys(allDay, ZONE))
      .toEqual(['2026-9-20']);
  });

  it('несколько суток — каждый день; середина подписана «весь день»', () => {
    const long = { ...meeting, endAt: '2026-10-22T03:00:00.000Z' }; // до 22.10 12:00
    expect(calendarEventDayKeys(long, ZONE)).toEqual(['2026-9-20', '2026-9-21', '2026-9-22']);
    expect(eventMinutesOnDay(long, day21, ZONE)).toEqual({ startMin: 0, endMin: 1440 });
    expect(eventTimeOnDay(long, day21, ZONE)).toBe('весь день');
  });

  it.each([62, 63, 90])('показывает последний день встречи длиной %i дней в сетке и повестке', days => {
    const end = new Date(Date.UTC(2030, 0, days));
    const long = { ...meeting, startAt: '2030-01-01T00:00:00Z', endAt: end.toISOString() };
    const day = new Date(2030, 0, days);
    const visible = calendarRange(day, 'day', ZONE);
    const key = '2030-2-' + day.getDate();
    expect(calendarEventDayKeys(long, ZONE)).toHaveLength(days);
    expect(calendarEventDayKeys(long, ZONE, visible)).toEqual([key]);
    expect(groupCalendarEventsByDay([long], ZONE, visible).map(g => g.key)).toEqual([key]);
  });

  it('отсекает годы до окна и не включает полночь после последнего дня', () => {
    const long = { ...meeting, startAt: '2026-12-01T00:00:00Z', endAt: '2028-12-31T15:00:00Z' };
    const visible = calendarRange(new Date(2028, 0, 1), 'year', ZONE);
    const keys = calendarEventDayKeys(long, ZONE, visible);
    expect(keys).toHaveLength(366);
    expect(keys[0]).toBe('2028-0-1');
    expect(keys[365]).toBe('2028-11-31');
    const after = calendarRange(new Date(2029, 0, 1), 'day', ZONE);
    expect(groupCalendarEventsByDay([long], ZONE, after)).toEqual([]);
  });

  it('повестка «Обзора»: в обоих днях, но не за краем окна', () => {
    expect(groupCalendarEventsByDay([meeting], ZONE).map((g) => g.key)).toEqual(['2026-9-20', '2026-9-21']);
    const only21 = calendarRange(day21, 'day', ZONE);
    const groups = groupCalendarEventsByDay([meeting], ZONE, only21);
    expect(groups.map((g) => g.key)).toEqual(['2026-9-21']);
    expect(groups[0]!.date.getDate()).toBe(21);
  });
});
