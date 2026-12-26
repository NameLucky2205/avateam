import { describe, expect, it } from 'vitest';
import { parseVEvents } from '../src/calendar/ical.js';
import { buildIcs, icsFileName } from '../src/calendar/ics-export.js';
import { zonedParts } from '@avateam/shared';

function invitation(start: string, end = ''): string {
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nSUMMARY:Встреча\r\n${start}\r\n${end}\r\nEND:VEVENT\r\nEND:VCALENDAR`;
}

function timezoneInvitation(tzid: string, offsets: Array<[string, string]>, event: string): string {
  const observances = offsets.map(([from, to], index) => {
    const type = index % 2 === 0 ? 'STANDARD' : 'DAYLIGHT';
    return `BEGIN:${type}\r\nDTSTART:16010101T000000\r\nTZOFFSETFROM:${from}\r\nTZOFFSETTO:${to}\r\nEND:${type}`;
  }).join('\r\n');
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTIMEZONE\r\nTZID:${tzid}\r\n${observances}\r\nEND:VTIMEZONE\r\n${event}\r\nEND:VCALENDAR`;
}

describe('время в приглашении iCalendar', () => {
  it('читает Outlook Russian Standard Time, не путая дату observance с датой встречи', () => {
    const title = 'Обсуждение проекта — синтетическое приглашение';
    const text = timezoneInvitation('Russian Standard Time', [['+0300', '+0300'], ['+0300', '+0300']],
      'BEGIN:VEVENT\r\nSUMMARY:Обсуждение проекта — синтетическое \r\n приглашение\r\n' +
      'DTSTART;TZID="Russian Standard Time":20261007T100000\r\n' +
      'DTEND;TZID="Russian Standard Time":20261007T110000\r\nEND:VEVENT');
    const events = parseVEvents(text, 'Asia/Yakutsk');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ title, startAt: '2026-10-07T07:00:00.000Z',
      endAt: '2026-10-07T08:00:00.000Z', allDay: false, sourceTimeZone: 'UTC+03:00' });
    expect(zonedParts(new Date(events[0]!.startAt), 'Asia/Yakutsk')).toMatchObject({ year: 2026, month: 10, day: 7, hour: 16 });
    expect(zonedParts(new Date(events[0]!.endAt!), 'Asia/Yakutsk')).toMatchObject({ hour: 17 });
  });

  it('читает Windows TZID без VTIMEZONE через официальный IANA-пояс', () => {
    expect(parseVEvents(invitation('DTSTART;TZID=Russian Standard Time:20261007T100000'))[0])
      .toMatchObject({ startAt: '2026-10-07T07:00:00.000Z', sourceTimeZone: 'Europe/Moscow' });
  });

  it.each([
    ['20260115T100000', '2026-01-15T18:00:00.000Z'],
    ['20260715T100000', '2026-07-15T17:00:00.000Z'],
  ])('применяет сезонное смещение известного Windows-пояса к %s', (date, startAt) => {
    const text = timezoneInvitation('Pacific Standard Time', [['-0700', '-0800'], ['-0800', '-0700']],
      `BEGIN:VEVENT\r\nDTSTART;TZID=Pacific Standard Time:${date}\r\nEND:VEVENT`);
    expect(parseVEvents(text)[0]).toMatchObject({ startAt, sourceTimeZone: 'America/Los_Angeles' });
  });

  it('использует одинаковое объявленное смещение неизвестного TZID с разделителями в кавычках', () => {
    const text = timezoneInvitation('Office: Moscow; fixed', [['+0300', '+0300']],
      'BEGIN:VEVENT\r\nDTSTART;TZID="Office: Moscow; fixed":20261007T100000\r\nEND:VEVENT');
    expect(parseVEvents(text)[0]).toMatchObject({ startAt: '2026-10-07T07:00:00.000Z', sourceTimeZone: 'UTC+03:00' });
  });

  it('не угадывает сезонные правила неизвестного VTIMEZONE', () => {
    const text = timezoneInvitation('Custom Seasonal Zone', [['+0300', '+0200'], ['+0200', '+0300']],
      'BEGIN:VEVENT\r\nDTSTART;TZID=Custom Seasonal Zone:20261007T100000\r\nEND:VEVENT');
    expect(parseVEvents(text)).toEqual([]);
  });

  it('не переносит отсутствующий час DST после разрешения Windows-пояса', () => {
    expect(parseVEvents(invitation('DTSTART;TZID=Pacific Standard Time:20260308T023000'))).toEqual([]);
  });

  it('оставляет явный UTC при неверной декларации TZID', () => {
    const text = timezoneInvitation('Russian Standard Time', [['+2400', '+2400']],
      'BEGIN:VEVENT\r\nDTSTART;TZID=Russian Standard Time:20261007T100000Z\r\nEND:VEVENT');
    expect(parseVEvents(text)[0]).toMatchObject({ startAt: '2026-10-07T10:00:00.000Z', sourceTimeZone: 'UTC' });
  });

  it('не выбирает одно из двух противоречивых объявлений одного TZID', () => {
    const event = 'BEGIN:VEVENT\r\nDTSTART;TZID=Custom Fixed Zone:20261007T100000\r\nEND:VEVENT';
    const first = timezoneInvitation('Custom Fixed Zone', [['+0300', '+0300']], '');
    const second = timezoneInvitation('Custom Fixed Zone', [['+0400', '+0400']], event);
    expect(parseVEvents(first.replace('END:VCALENDAR', '') + second)).toEqual([]);
  });

  it.each(['+2400', '+0360', '+030060', '-0000', '+03:00'])('отклоняет неверное объявленное смещение %s', (offset) => {
    const text = timezoneInvitation('Russian Standard Time', [[offset, offset]],
      'BEGIN:VEVENT\r\nDTSTART;TZID=Russian Standard Time:20261007T100000\r\nEND:VEVENT');
    expect(parseVEvents(text)).toEqual([]);
  });

  it('не принимает фиксированный пояс, если у одного observance отсутствует смещение', () => {
    const text = timezoneInvitation('Custom Fixed Zone', [['+0300', '+0300'], ['+0300', '+0300']],
      'BEGIN:VEVENT\r\nDTSTART;TZID=Custom Fixed Zone:20261007T100000\r\nEND:VEVENT')
      .replace('TZOFFSETTO:+0300\r\nEND:DAYLIGHT', 'END:DAYLIGHT');
    expect(parseVEvents(text)).toEqual([]);
  });

  it('переводит московский TZID в настоящий момент UTC', () => {
    const event = parseVEvents(invitation('DTSTART;TZID=Europe/Moscow:20301006T150000',
      'DTEND;TZID=Europe/Moscow:20301006T160000'))[0]!;
    expect(event.startAt).toBe('2030-10-06T12:00:00.000Z');
    expect(event.endAt).toBe('2030-10-06T13:00:00.000Z');
    expect(event.allDay).toBe(false);
  });

  it('оставляет явный UTC и дату на весь день без сдвига', () => {
    expect(parseVEvents(invitation('DTSTART:20301006T150000Z'))[0]?.startAt).toBe('2030-10-06T15:00:00.000Z');
    expect(parseVEvents(invitation('DTSTART;VALUE=DATE:20301006', 'DTEND;VALUE=DATE:20301007'))[0])
      .toMatchObject({ startAt: '2030-10-06T00:00:00.000Z', endAt: '2030-10-07T00:00:00.000Z', allDay: true });
  });

  it('использует явно переданный пояс для времени без TZID', () => {
    expect(parseVEvents(invitation('DTSTART:20301006T150000'), 'Asia/Yakutsk')[0]?.startAt)
      .toBe('2030-10-06T06:00:00.000Z');
  });

  it.each([
    ['America/Los_Angeles', '2030-10-06T07:00:00.000Z', '2030-10-07T07:00:00.000Z'],
    ['Asia/Yakutsk', '2030-10-05T15:00:00.000Z', '2030-10-06T15:00:00.000Z'],
  ])('сохраняет календарные сутки DATE в личном поясе %s', (timeZone, startAt, endAt) => {
    const event = parseVEvents(invitation('DTSTART;VALUE=DATE:20301006', 'DTEND;VALUE=DATE:20301007'), timeZone)[0];
    expect(event).toMatchObject({ startAt, endAt, allDay: true });
  });

  it('all-day остаётся одним местным днём на 23-часовой границе DST', () => {
    const event = parseVEvents(invitation('DTSTART;VALUE=DATE:20300310', 'DTEND;VALUE=DATE:20300311'), 'America/Los_Angeles')[0]!;
    expect(event).toMatchObject({ startAt: '2030-03-10T08:00:00.000Z', endAt: '2030-03-11T07:00:00.000Z', allDay: true });
    expect(new Date(event.endAt!).getTime() - new Date(event.startAt).getTime()).toBe(23 * 3_600_000);
  });

  it('DATE Сантьяго начинается в 01:00 после пропуска полуночи и сохраняется при экспорте', () => {
    const event = parseVEvents(invitation('DTSTART;VALUE=DATE:20260906', 'DTEND;VALUE=DATE:20260907'), 'America/Santiago')[0]!;
    expect(event).toMatchObject({ startAt: '2026-09-06T04:00:00.000Z', endAt: '2026-09-07T03:00:00.000Z', allDay: true });
    const text = buildIcs({ uid: 'midnight-gap', title: 'Весь день', allDay: true, timeZone: 'America/Santiago',
      startAt: new Date(event.startAt), endAt: new Date(event.endAt!) });
    expect(text).toContain('DTSTART;VALUE=DATE:20260906');
    expect(parseVEvents(text, 'America/Santiago')[0]).toMatchObject({ startAt: event.startAt, endAt: event.endAt, allDay: true });
  });

  it('DATE полностью пропущенных суток не становится приглашением на соседний день', () => {
    expect(parseVEvents(invitation('DTSTART;VALUE=DATE:20111230'), 'Pacific/Apia')).toEqual([]);
  });

  it('не угадывает неизвестный TZID как UTC', () => {
    expect(parseVEvents(invitation('DTSTART;TZID=Unknown/Timezone:20301006T150000'))).toEqual([]);
  });

  it.each(['DTSTART:20300230T150000Z', 'DTSTART;VALUE=DATE:20300230',
    'DTSTART:20301006T250000Z', 'DTSTART;VALUE=DATE:20301006T150000Z'])('отбрасывает невозможную дату %s', (start) => {
    expect(parseVEvents(invitation(start))).toEqual([]);
  });

  it('не переносит несуществующий час при переходе на летнее время', () => {
    expect(parseVEvents(invitation('DTSTART;TZID=Europe/Berlin:20300331T023000'))).toEqual([]);
  });

  it('сохраняет время и длинное название собственного экспортированного приглашения', () => {
    const title = 'Встреча по проекту с длинным названием '.repeat(5).trim();
    const text = buildIcs({ uid: 'calendar-timezone-test', title,
      startAt: new Date('2030-10-06T12:00:00Z'), endAt: new Date('2030-10-06T13:00:00Z'),
      allDay: false, location: 'https://telemost.yandex.ru/j/test', method: 'REQUEST' });
    expect(parseVEvents(text)[0]).toMatchObject({ title, startAt: '2030-10-06T12:00:00.000Z', endAt: '2030-10-06T13:00:00.000Z' });
  });

  it.each([
    ['Asia/Yakutsk', '2030-10-05T15:00:00.000Z', '2030-10-06T15:00:00.000Z'],
    ['America/Los_Angeles', '2030-10-06T07:00:00.000Z', '2030-10-07T07:00:00.000Z'],
  ])('экспорт all-day в поясе %s сохраняет местную дату при обратном чтении', (timeZone, startAt, endAt) => {
    const text = buildIcs({ uid: 'all-day-roundtrip', title: 'Весь день',
      startAt: new Date(startAt), endAt: new Date(endAt), allDay: true, timeZone });
    expect(text).toContain('DTSTART;VALUE=DATE:20301006');
    expect(text).toContain('DTEND;VALUE=DATE:20301007');
    expect(parseVEvents(text, timeZone)[0]).toMatchObject({ startAt, endAt, allDay: true });
    expect(icsFileName('Весь день', new Date(startAt), timeZone)).toBe('Весь-день-2030-10-06.ics');
  });

  it('экспорт all-day без окончания использует следующий календарный день', () => {
    const text = buildIcs({ uid: 'all-day-no-end', title: 'Весь день',
      startAt: new Date('2030-03-10T08:00:00Z'), endAt: null, allDay: true, timeZone: 'America/Los_Angeles' });
    expect(parseVEvents(text, 'America/Los_Angeles')[0]).toMatchObject({
      startAt: '2030-03-10T08:00:00.000Z', endAt: '2030-03-11T07:00:00.000Z', allDay: true,
    });
  });
});
