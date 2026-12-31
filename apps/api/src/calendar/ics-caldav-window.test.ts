import { beforeEach, describe, expect, it, vi } from 'vitest';

const { safeOutboundFetch } = vi.hoisted(() => ({ safeOutboundFetch: vi.fn() }));
vi.mock('../security/outbound-http.js', () => ({ safeOutboundFetch }));

import { IcsCalendarProvider } from './ics.js';
import { CalDavCalendarProvider } from './caldav.js';

const FEED = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  // Многодневное событие 25–28 декабря (DTEND)
  'BEGIN:VEVENT',
  'UID:multiday-dtend',
  'DTSTART;VALUE=DATE:20261225',
  'DTEND;VALUE=DATE:20261228',
  'SUMMARY:Конференция 25–28',
  'BEGIN:VALARM',
  'SUMMARY:Reminder',
  'UID:alarm-should-not-overwrite',
  'END:VALARM',
  'END:VEVENT',
  // Многодневное событие 25–28 декабря (DURATION:P3D)
  'BEGIN:VEVENT',
  'UID:multiday-duration',
  'DTSTART;VALUE=DATE:20261225',
  'DURATION:P3D',
  'SUMMARY:Выставка P3D',
  'END:VEVENT',
  // Ночное событие 23:30–00:30 через полночь 26→27 декабря
  'BEGIN:VEVENT',
  'UID:overnight',
  'DTSTART:20261226T233000Z',
  'DTEND:20261227T003000Z',
  'SUMMARY:Ночной релиз',
  'END:VEVENT',
  // Закончилось ровно на границе from (27.12 00:00) — не должно попасть в окно [27, 28)
  'BEGIN:VEVENT',
  'UID:ended-at-from',
  'DTSTART;VALUE=DATE:20261225',
  'DTEND;VALUE=DATE:20261227',
  'SUMMARY:Завершилось до окна',
  'END:VEVENT',
  // Начинается ровно на границе to (28.12 00:00) — не должно попасть в окно [27, 28)
  'BEGIN:VEVENT',
  'UID:starts-at-to',
  'DTSTART:20261228T000000Z',
  'DTEND:20261228T010000Z',
  'SUMMARY:Начнётся после окна',
  'END:VEVENT',
  // Обычное событие внутри окна
  'BEGIN:VEVENT',
  'UID:inside',
  'DTSTART:20261227T100000Z',
  'DURATION:PT1H',
  'SUMMARY:Внутри дня',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const from = new Date('2026-12-27T00:00:00.000Z');
const to = new Date('2026-12-28T00:00:00.000Z');

beforeEach(() => {
  safeOutboundFetch.mockReset();
});

describe('фильтр пересечения окна в ICS и CalDAV (#486, #548, #487)', () => {
  it('IcsCalendarProvider.fetchEvents сохраняет многодневные и ночные события, пересекающие окно', async () => {
    safeOutboundFetch.mockResolvedValueOnce(new Response(FEED, { status: 200 }));
    const provider = new IcsCalendarProvider({ url: 'https://cal.example.test/feed.ics', username: '', password: '' });
    const events = await provider.fetchEvents(from, to);

    expect(events.map((e) => e.externalId)).toEqual([
      'multiday-dtend',
      'multiday-duration',
      'overnight',
      'inside',
    ]);
    expect(events.find((e) => e.externalId === 'multiday-dtend')?.title).toBe('Конференция 25–28');
    expect(events.find((e) => e.externalId === 'multiday-duration')?.endAt).toBe('2026-12-28T00:00:00.000Z');
    expect(events.find((e) => e.externalId === 'inside')?.endAt).toBe('2026-12-27T11:00:00.000Z');
  });

  it('CalDavCalendarProvider.fetchEvents также применяет пересечение окна для многодневных и ночных событий', async () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response><d:propstat><d:prop>
          <c:calendar-data>${FEED.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</c:calendar-data>
        </d:prop></d:propstat></d:response>
      </d:multistatus>`;
    safeOutboundFetch.mockResolvedValueOnce(new Response(xml, { status: 207 }));
    const provider = new CalDavCalendarProvider({ url: 'https://cal.example.test/dav/', username: 'u', password: 'p' });
    const events = await provider.fetchEvents(from, to);

    expect(events.map((e) => e.externalId)).toEqual([
      'multiday-dtend',
      'multiday-duration',
      'overnight',
      'inside',
    ]);
  });
});
