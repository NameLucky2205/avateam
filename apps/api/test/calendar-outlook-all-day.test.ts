import { afterEach, describe, expect, it, vi } from 'vitest';
import { OutlookCalendarProvider } from '../src/calendar/outlook.js';

afterEach(() => vi.unstubAllGlobals());

describe('даты all-day Microsoft Graph', () => {
  it('сохраняет civil date независимо от timeZone ответа и оставляет timed UTC моментом', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ value: [
      { id: 'all-day', subject: 'Весь день', isAllDay: true,
        start: { dateTime: '2030-10-06T00:00:00.0000000', timeZone: 'Yakutsk Standard Time' },
        end: { dateTime: '2030-10-07T00:00:00.0000000', timeZone: 'Yakutsk Standard Time' } },
      { id: 'timed', subject: 'Встреча', isAllDay: false,
        start: { dateTime: '2030-10-06T12:00:00.0000000', timeZone: 'UTC' },
        end: { dateTime: '2030-10-06T13:00:00.0000000', timeZone: 'UTC' } },
    ] }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const provider = new OutlookCalendarProvider(1, {
      accessToken: 'fake-calendar-test-token', refreshToken: 'fake-refresh', expiry: '2099-01-01T00:00:00Z', email: '',
    }, vi.fn());
    const events = await provider.fetchEvents(new Date('2030-10-05'), new Date('2030-10-08'));
    expect(events[0]).toMatchObject({ allDay: true, startAt: '2030-10-06T00:00:00.000Z', endAt: '2030-10-07T00:00:00.000Z' });
    expect(events[1]).toMatchObject({ allDay: false, startAt: '2030-10-06T12:00:00.000Z', endAt: '2030-10-06T13:00:00.000Z' });
  });
});
