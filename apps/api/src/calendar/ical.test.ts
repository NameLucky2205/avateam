import { describe, expect, it } from 'vitest';
import { parseVEvents } from './ical.js';
import { buildIcs } from './ics-export.js';
import { parsePastedInvitation } from './suggestions.js';

describe('parseVEvents: вложенные компоненты VALARM (#487)', () => {
  it('игнорирует SUMMARY, UID, LOCATION, DTSTART, DTEND и DURATION внутри BEGIN:VALARM', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:event-master-123@example.test',
      'DTSTART:20261228T100000Z',
      'DTEND:20261228T110000Z',
      'SUMMARY:Созвон по релизу',
      'LOCATION:Переговорная А',
      'BEGIN:VALARM',
      'ACTION:EMAIL',
      'TRIGGER:-PT15M',
      'DURATION:PT5M',
      'REPEAT:2',
      'UID:alarm-uid-overwrite@example.test',
      'SUMMARY:Reminder',
      'LOCATION:Alarm Room',
      'DTSTART:20261228T094500Z',
      'DTEND:20261228T095000Z',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const [ev] = parseVEvents(ics);
    expect(ev).toEqual({
      title: 'Созвон по релизу',
      startAt: '2026-12-28T10:00:00.000Z',
      endAt: '2026-12-28T11:00:00.000Z',
      allDay: false,
      location: 'Переговорная А',
      externalId: 'event-master-123@example.test',
      sourceTimeZone: 'UTC',
    });
  });

  it('читает свойства VEVENT после END:VALARM и выдерживает вложенность и разный регистр', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'begin:vevent',
      'DTSTART:20261228T100000Z',
      'begin:valarm',
      'SUMMARY:Alarm 1',
      'UID:alarm-1',
      'DURATION:PT15M',
      'BEGIN:X-CUSTOM-INNER',
      'SUMMARY:Nested inner',
      'END:X-CUSTOM-INNER',
      'end:valarm',
      'SUMMARY:Настоящее название',
      'LOCATION:Офис 301',
      'UID:real-uid-42',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'SUMMARY:Alarm 2',
      'END:VALARM',
      'end:vevent',
      'END:VCALENDAR',
    ].join('\r\n');

    const [ev] = parseVEvents(ics);
    expect(ev).toMatchObject({
      title: 'Настоящее название',
      location: 'Офис 301',
      externalId: 'real-uid-42',
      startAt: '2026-12-28T10:00:00.000Z',
      endAt: null,
    });
  });

  it('корректно завершает VEVENT при незакрытом VALARM и не теряет следующие события', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:first',
      'DTSTART:20261228T100000Z',
      'SUMMARY:Первое',
      'BEGIN:VALARM',
      'SUMMARY:Reminder',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:second',
      'DTSTART:20261229T100000Z',
      'SUMMARY:Второе',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const events = parseVEvents(ics);
    expect(events.map((e) => ({ uid: e.externalId, title: e.title }))).toEqual([
      { uid: 'first', title: 'Первое' },
      { uid: 'second', title: 'Второе' },
    ]);
  });
});

describe('parseVEvents: вычисление окончания из DURATION (#548)', () => {
  it('вычисляет endAt для UTC-события из DURATION:PT2H аналогично DTEND', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:qa-duration',
      'DTSTART:20261228T100000Z',
      'DURATION:PT2H',
      'SUMMARY:QA-TEST duration',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const [ev] = parseVEvents(ics);
    expect(ev).toMatchObject({
      title: 'QA-TEST duration',
      startAt: '2026-12-28T10:00:00.000Z',
      endAt: '2026-12-28T12:00:00.000Z',
      allDay: false,
    });
  });

  it('поддерживает составной DURATION, недели, знак + и порядок DURATION до DTSTART', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'DURATION:P1DT2H30M15S',
      'DTSTART:20261228T100000Z',
      'SUMMARY:Compound',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART:20261228T100000Z',
      'DURATION:+PT45M',
      'SUMMARY:PlusMinutes',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART:20261228T100000Z',
      'DURATION:P2W',
      'SUMMARY:TwoWeeks',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const events = parseVEvents(ics);
    expect(events[0]?.endAt).toBe('2026-12-29T12:30:15.000Z');
    expect(events[1]?.endAt).toBe('2026-12-28T10:45:00.000Z');
    expect(events[2]?.endAt).toBe('2027-01-11T10:00:00.000Z');
  });

  it('корректно считает all-day с DURATION:P3D и P1W, включая переход года и DST', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'DTSTART;VALUE=DATE:20261228',
      'DURATION:P3D',
      'SUMMARY:Три дня',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART;VALUE=DATE:20261228',
      'DURATION:P1W',
      'SUMMARY:Неделя через Новый год',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const utcEvents = parseVEvents(ics, 'UTC');
    expect(utcEvents[0]).toMatchObject({
      startAt: '2026-12-28T00:00:00.000Z',
      endAt: '2026-12-31T00:00:00.000Z',
      allDay: true,
    });
    expect(utcEvents[1]).toMatchObject({
      startAt: '2026-12-28T00:00:00.000Z',
      endAt: '2027-01-04T00:00:00.000Z',
      allDay: true,
    });

    const dstAllDay = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'DTSTART;VALUE=DATE:20260328',
      'DURATION:P3D',
      'SUMMARY:Через летнее время',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const [berlinEv] = parseVEvents(dstAllDay, 'Europe/Berlin');
    // 28.03 00:00 CET = 27.03 23:00Z; 31.03 00:00 CEST = 30.03 22:00Z
    expect(berlinEv).toMatchObject({
      startAt: '2026-03-27T23:00:00.000Z',
      endAt: '2026-03-30T22:00:00.000Z',
      allDay: true,
    });
  });

  it('соблюдает RFC 5545 §3.3.6 для IANA TZID через переходы DST (номинальные дни vs точные часы)', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      // Весенний перевод в Europe/Berlin: 2026-03-29 02:00 -> 03:00
      'BEGIN:VEVENT',
      'DTSTART;TZID=Europe/Berlin:20260328T100000',
      'DURATION:P1D',
      'SUMMARY:NominalSpringDay',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART;TZID=Europe/Berlin:20260329T013000',
      'DURATION:PT2H',
      'SUMMARY:ExactSpringHours',
      'END:VEVENT',
      // Осенний перевод в Europe/Berlin: 2026-10-25 03:00 -> 02:00
      'BEGIN:VEVENT',
      'DTSTART;TZID=Europe/Berlin:20261024T100000',
      'DURATION:P1D',
      'SUMMARY:NominalFallDay',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const [springDay, springHours, fallDay] = parseVEvents(ics);
    // 28.03 10:00 CET (09:00Z) + P1D = 29.03 10:00 CEST (08:00Z)
    expect(springDay?.startAt).toBe('2026-03-28T09:00:00.000Z');
    expect(springDay?.endAt).toBe('2026-03-29T08:00:00.000Z');
    // 29.03 01:30 CET (00:30Z) + PT2H = 02:30Z (04:30 CEST)
    expect(springHours?.startAt).toBe('2026-03-29T00:30:00.000Z');
    expect(springHours?.endAt).toBe('2026-03-29T02:30:00.000Z');
    // 24.10 10:00 CEST (08:00Z) + P1D = 25.10 10:00 CET (09:00Z)
    expect(fallDay?.startAt).toBe('2026-10-24T08:00:00.000Z');
    expect(fallDay?.endAt).toBe('2026-10-25T09:00:00.000Z');
  });

  it('отдаёт приоритет DTEND над DURATION и отклоняет некорректные/нулевые/отрицательные DURATION', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'DTSTART:20261228T100000Z',
      'DTEND:20261228T113000Z',
      'DURATION:PT5H',
      'SUMMARY:DtendWins',
      'END:VEVENT',
      ...['-PT1H', 'PT0S', 'P0D', 'P', 'PT', 'P1DT', 'P1W2D', 'P1Y', 'P999999999999D'].map((dur, i) => [
        'BEGIN:VEVENT',
        'DTSTART:20261228T100000Z',
        `DURATION:${dur}`,
        `SUMMARY:Invalid${i}`,
        'END:VEVENT',
      ].join('\r\n')),
      'BEGIN:VEVENT',
      'DTSTART;VALUE=DATE:20261228',
      'DURATION:PT2H',
      'SUMMARY:InvalidTimeOnDate',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const events = parseVEvents(ics);
    expect(events[0]?.endAt).toBe('2026-12-28T11:30:00.000Z');
    for (let i = 1; i < events.length; i++) {
      expect(events[i]?.endAt, `case ${events[i]?.title}`).toBeNull();
    }
  });

  it('не падает с RangeError на экстремальных DURATION с TZID (P99979546D / P6000W / year 9999)', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'DTSTART;TZID=America/New_York:20261228T100000',
      'DURATION:P99979546D',
      'SUMMARY:ExtremeDaysTzid',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART;TZID=America/New_York:20261228T100000',
      'DURATION:P6000W',
      'SUMMARY:ExtremeWeeksTzid',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART;TZID=America/New_York:20261228T100000',
      'DURATION:P36500D',
      'SUMMARY:MaxAllowedDays',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART;TZID=America/New_York:99991231T100000',
      'DURATION:P36500D',
      'SUMMARY:Year9999Overflow',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const events = parseVEvents(ics);
    expect(events).toHaveLength(4);
    expect(events[0]).toMatchObject({ title: 'ExtremeDaysTzid', endAt: null });
    expect(events[1]).toMatchObject({ title: 'ExtremeWeeksTzid', endAt: null });
    expect(events[2]?.endAt).toMatch(/^2126-12-04T15:00:00\.000Z$/);
    expect(events[3]?.title).toBe('Year9999Overflow');
  });

  it('переносит DURATION и игнорирует VALARM в parsePastedInvitation (suggestions.ts)', () => {
    const pasted = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:paste-dur-1',
      'DTSTART:20261228T100000Z',
      'DURATION:PT2H',
      'SUMMARY:Демо для клиента',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'SUMMARY:Reminder',
      'DURATION:PT15M',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const draft = parsePastedInvitation(pasted, 'UTC');
    expect(draft).toMatchObject({
      title: 'Демо для клиента',
      startAt: '2026-12-28T10:00:00.000Z',
      endAt: '2026-12-28T12:00:00.000Z',
      fromIcs: true,
    });
  });
});

describe('parseVEvents: однопроходное снятие экранирования обратных слэшей (#547)', () => {
  it('не превращает C:\\new и C:\\New в перевод строки в SUMMARY и LOCATION', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'DTSTART:20261228T100000Z',
      'SUMMARY:C:\\\\new и C:\\\\New',
      'LOCATION:D:\\\\notes\\\\new',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const [ev] = parseVEvents(ics);
    expect(ev?.title).toBe('C:\\new и C:\\New');
    expect(ev?.location).toBe('D:\\notes\\new');
  });

  it('сохраняет точность round-trip buildIcs → parseVEvents для обратных слэшей, запятых, точек с запятой и переносов', () => {
    const cases = [
      { title: 'C:\\new', location: 'C:\\New\\path' },
      { title: 'A\\,B', location: 'X\\;Y' },
      { title: 'A\\\nB', location: 'A\\\\nB' },
      { title: 'Отдел, продажи; этап 1\nстрока 2\\конец', location: 'Корпус 1, комн. 2; \\new' },
    ];

    for (const c of cases) {
      const exported = buildIcs({
        uid: 'roundtrip@avateam',
        title: c.title,
        location: c.location,
        startAt: new Date('2026-12-28T10:00:00.000Z'),
        endAt: new Date('2026-12-28T11:00:00.000Z'),
        allDay: false,
      });
      const [parsed] = parseVEvents(exported);
      expect(parsed?.title).toBe(c.title);
      expect(parsed?.location).toBe(c.location);
    }
  });

  it('разворачивает \\n и \\N в перенос строки, не съедая одиночный слэш перед прочими символами', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'DTSTART:20261228T100000Z',
      'SUMMARY:Строка1\\nСтрока2\\NСтрока3',
      'LOCATION:C:\\temp\\dir',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const [ev] = parseVEvents(ics);
    expect(ev?.title).toBe('Строка1\nСтрока2\nСтрока3');
    expect(ev?.location).toBe('C:\\temp\\dir');
  });
});
