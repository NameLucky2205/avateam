import { describe, expect, it } from 'vitest';
import type { CalendarInvitationDraft } from '../api';
import {
  CALENDAR_HOUR_HEIGHT, CALENDAR_MIN_EVENT_HEIGHT, calendarDaysDiff, calendarEventDayKey, calendarEventDayKeys,
  calendarRange, combineMeetingDate, eventMinutesOnDay, eventTimeOnDay, exclusiveAllDayEnd, formatEventTime,
  groupCalendarEventsByDay, invitationFields, layoutTimedBlocks, localDateParts, monthDays, moveEventToDay,
  recordCivilDate, shiftCalendarDate, shiftEventByDrag,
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

describe('перетаскивание продолжения многодневной встречи (GitLab #702)', () => {
  const ZONE = 'Asia/Yakutsk';
  // Пн 19.01.2026 10:00 — Ср 21.01.2026 12:00 по Якутску (UTC+9).
  const multiDay: Pick<CalendarEvent, 'startAt' | 'endAt' | 'allDay'> = {
    startAt: '2026-01-19T01:00:00.000Z',
    endAt: '2026-01-21T03:00:00.000Z',
    allDay: false,
  };
  const mon = new Date(2026, 0, 19, 12);
  const tue = new Date(2026, 0, 20, 12);
  const wed = new Date(2026, 0, 21, 12);

  it('calendarDaysDiff считает разницу в календарных днях без сбоев DST', () => {
    expect(calendarDaysDiff(mon, wed)).toBe(2);
    expect(calendarDaysDiff(wed, mon)).toBe(-2);
    expect(calendarDaysDiff(tue, tue)).toBe(0);
    // Переход на летнее/зимнее время в разных браузерных поясах не ломает разницу.
    expect(calendarDaysDiff(new Date(2026, 2, 28, 0), new Date(2026, 2, 30, 0))).toBe(2);
  });

  it('отпускание продолжения на том же дне не меняет встречу', () => {
    expect(shiftEventByDrag(multiDay, tue, tue, ZONE)).toBeNull();
    expect(shiftEventByDrag(multiDay, wed, wed, ZONE)).toBeNull();
  });

  it('перенос со вторника на среду сдвигает всю встречу на +1 день (старт во вторник, конец в четверг)', () => {
    const shifted = shiftEventByDrag(multiDay, tue, wed, ZONE);
    expect(shifted).not.toBeNull();
    expect(shifted!.startAt.toISOString()).toBe('2026-01-20T01:00:00.000Z');
    expect(shifted!.endAt!.toISOString()).toBe('2026-01-22T03:00:00.000Z');
  });

  it('перенос со среды на понедельник сдвигает всю встречу на −2 дня (старт в субботу)', () => {
    const shifted = shiftEventByDrag(multiDay, wed, mon, ZONE);
    expect(shifted).not.toBeNull();
    expect(shifted!.startAt.toISOString()).toBe('2026-01-17T01:00:00.000Z');
    expect(shifted!.endAt!.toISOString()).toBe('2026-01-19T03:00:00.000Z');
  });

  it('встреча через полночь сдвигается корректно при взятии за второй день', () => {
    const overnight: Pick<CalendarEvent, 'startAt' | 'endAt' | 'allDay'> = {
      startAt: '2026-01-19T14:30:00.000Z', // 19.01 23:30 Якутск
      endAt: '2026-01-19T15:30:00.000Z',   // 20.01 00:30 Якутск
      allDay: false,
    };
    expect(shiftEventByDrag(overnight, tue, tue, ZONE)).toBeNull();
    const shifted = shiftEventByDrag(overnight, tue, wed, ZONE);
    expect(shifted!.startAt.toISOString()).toBe('2026-01-20T14:30:00.000Z');
    expect(shifted!.endAt!.toISOString()).toBe('2026-01-20T15:30:00.000Z');
  });

  it('многодневное allDay-событие сохраняет точные границы суток при переносе через DST', () => {
    const allDayDst: Pick<CalendarEvent, 'startAt' | 'endAt' | 'allDay'> = {
      startAt: '2026-03-27T23:00:00.000Z', // 28.03 00:00 Europe/Berlin (CET)
      endAt: '2026-03-29T22:00:00.000Z',   // 30.03 00:00 Europe/Berlin (CEST)
      allDay: true,
    };
    const shifted = shiftEventByDrag(allDayDst, new Date(2026, 2, 29, 12), new Date(2026, 2, 30, 12), 'Europe/Berlin');
    expect(shifted).not.toBeNull();
    expect(localDateParts(shifted!.startAt, 'Europe/Berlin')).toEqual({ date: '2026-03-29', time: '00:00' });
    expect(localDateParts(shifted!.endAt!, 'Europe/Berlin')).toEqual({ date: '2026-03-31', time: '00:00' });
  });

  it('без sourceDay работает как перенос начала прямо на целевой день', () => {
    expect(shiftEventByDrag(multiDay, null, mon, ZONE)).toBeNull();
    const shifted = shiftEventByDrag(multiDay, null, wed, ZONE);
    expect(shifted!.startAt.toISOString()).toBe('2026-01-21T01:00:00.000Z');
  });

  it('перетаскивание задачи без времени (allDay=true, source=task) сохраняет 23:59 локального пояса, а не сбрасывает в полночь', () => {
    // 2026-12-15 23:59:00 Asia/Yakutsk (UTC+9) = 2026-12-15T14:59:00.000Z
    const dateOnlyTask: Pick<CalendarEvent, 'startAt' | 'endAt' | 'allDay' | 'source'> = {
      source: 'task',
      startAt: '2026-12-15T14:59:00.000Z',
      endAt: null,
      allDay: true,
    };
    const dec15 = new Date(2026, 11, 15, 12);
    const dec16 = new Date(2026, 11, 16, 12);

    expect(shiftEventByDrag(dateOnlyTask, dec15, dec15, ZONE)).toBeNull();
    const shifted = shiftEventByDrag(dateOnlyTask, dec15, dec16, ZONE);
    expect(shifted).not.toBeNull();
    expect(shifted!.startAt.toISOString()).toBe('2026-12-16T14:59:00.000Z');
    expect(shifted!.endAt).toBeNull();
    expect(localDateParts(shifted!.startAt, ZONE)).toEqual({ date: '2026-12-16', time: '23:59' });

    // Для allDay-встречи (source='meeting') по-прежнему ставится полночь 00:00.
    const allDayMeeting: Pick<CalendarEvent, 'startAt' | 'endAt' | 'allDay' | 'source'> = {
      source: 'meeting',
      startAt: '2026-12-14T15:00:00.000Z',
      endAt: '2026-12-15T15:00:00.000Z',
      allDay: true,
    };
    const shiftedMeeting = shiftEventByDrag(allDayMeeting, dec15, dec16, ZONE);
    expect(localDateParts(shiftedMeeting!.startAt, ZONE)).toEqual({ date: '2026-12-16', time: '00:00' });
    expect(localDateParts(shiftedMeeting!.endAt!, ZONE)).toEqual({ date: '2026-12-17', time: '00:00' });
  });
});

describe('раскладка коротких встреч без визуального перекрытия (GitLab #701)', () => {
  it('короткие встречи 10:00–10:15 и 10:25–10:40 раскладываются в две колонки', () => {
    const laid = layoutTimedBlocks([
      { item: 'a', startMin: 10 * 60, endMin: 10 * 60 + 15 },
      { item: 'b', startMin: 10 * 60 + 25, endMin: 10 * 60 + 40 },
    ], { hourHeight: CALENDAR_HOUR_HEIGHT, minHeightPx: CALENDAR_MIN_EVENT_HEIGHT });

    expect(laid).toHaveLength(2);
    expect(laid[0]).toMatchObject({ item: 'a', column: 0, columns: 2, height: 24 });
    expect(laid[1]).toMatchObject({ item: 'b', column: 1, columns: 2, height: 24 });
    // Подтверждаем, что без разнесения по колонкам блоки визуально пересекались бы.
    expect(laid[0]!.top + laid[0]!.height).toBeGreaterThan(laid[1]!.top);
  });

  it('граница 32 vs 33 минуты при HOUR_HEIGHT=44 и minHeight=24px совпадает с геометрией', () => {
    // 32 минуты: top1 + 24 = 464 > top2 = 463.47 → разные колонки
    const overlap32 = layoutTimedBlocks([
      { item: 'a', startMin: 600, endMin: 615 },
      { item: 'b', startMin: 632, endMin: 647 },
    ]);
    expect(overlap32.map((b) => [b.column, b.columns])).toEqual([[0, 2], [1, 2]]);

    // 33 минуты: top1 + 24 = 464 < top2 = 464.2 → обе на полную ширину
    const clear33 = layoutTimedBlocks([
      { item: 'a', startMin: 600, endMin: 615 },
      { item: 'b', startMin: 633, endMin: 648 },
    ]);
    expect(clear33.map((b) => [b.column, b.columns])).toEqual([[0, 1], [0, 1]]);
  });

  it('цепочка из трёх коротких встреч переиспользует освободившуюся колонку без наложения', () => {
    const chain = layoutTimedBlocks([
      { item: 'a', startMin: 600, endMin: 615 }, // 10:00 (440..464)
      { item: 'b', startMin: 625, endMin: 640 }, // 10:25 (458.3..482.3)
      { item: 'c', startMin: 650, endMin: 665 }, // 10:50 (476.7..500.7)
    ]);
    expect(chain.map((b) => [b.item, b.column, b.columns])).toEqual([
      ['a', 0, 2],
      ['b', 1, 2],
      ['c', 0, 2],
    ]);
    expect(chain[0]!.top + chain[0]!.height).toBeLessThanOrEqual(chain[2]!.top);
  });

  it('часовые встречи стык в стык (10:00–11:00 и 11:00–12:00) не дробятся на колонки', () => {
    const hourly = layoutTimedBlocks([
      { item: 'a', startMin: 600, endMin: 660 },
      { item: 'b', startMin: 660, endMin: 720 },
    ]);
    expect(hourly.map((b) => [b.column, b.columns])).toEqual([[0, 1], [0, 1]]);
  });
});

describe('гражданская дата записи в поясе организации (GitLab #679)', () => {
  it('нормализованные сервером 00:00 и 23:59 Якутска дают один день 2026-12-15 независимо от пояса браузера', () => {
    const start = recordCivilDate('2026-12-14T15:00:00.000Z', 'Asia/Yakutsk')!;
    const due = recordCivilDate('2026-12-15T14:59:00.000Z', 'Asia/Yakutsk')!;
    expect(localDateParts(start).date).toBe('2026-12-15');
    expect(localDateParts(due).date).toBe('2026-12-15');
  });

  it('голая дата YYYY-MM-DD не сдвигается на день назад ни в одном поясе, включая America/Los_Angeles', () => {
    for (const tz of ['Asia/Yakutsk', 'Europe/Moscow', 'UTC', 'America/Los_Angeles', 'Asia/Vladivostok']) {
      expect(localDateParts(recordCivilDate('2026-12-15', tz)!).date).toBe('2026-12-15');
    }
  });

  it('полночь UTC в поясе организации Asia/Yakutsk / Europe/Moscow / UTC остаётся 2026-12-15', () => {
    for (const tz of ['Asia/Yakutsk', 'Europe/Moscow', 'UTC']) {
      expect(localDateParts(recordCivilDate('2026-12-15T00:00:00.000Z', tz)!).date).toBe('2026-12-15');
    }
  });

  it('отвергает пустые и несуществующие даты', () => {
    expect(recordCivilDate(null, 'Asia/Yakutsk')).toBeNull();
    expect(recordCivilDate('', 'Asia/Yakutsk')).toBeNull();
    expect(recordCivilDate('2026-02-31', 'Asia/Yakutsk')).toBeNull();
    expect(recordCivilDate('not-a-date', 'Asia/Yakutsk')).toBeNull();
  });
});
