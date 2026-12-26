import { afterEach, describe, expect, it, vi } from 'vitest';
import { IcsCalendarProvider } from '../calendar/ics.js';
import { CalDavCalendarProvider } from '../calendar/caldav.js';

afterEach(() => vi.unstubAllEnvs());

describe('SSRF в подключениях календаря', () => {
  it.each([
    'http://127.0.0.1:4000/api/health',
    'http://169.254.169.254/latest/meta-data/',
    'http://192.168.1.1/calendar',
    'http://[::1]/calendar',
    'https://user:password@example.com/calendar',
  ])('ICS и CalDAV отклоняют %s до отправки запроса', async (url) => {
    vi.stubEnv('AVATEAM_TEST_ALLOW_PRIVATE_HTTP', '0');
    const cfg = { url, username: 'member', password: 'secret' };
    const from = new Date('2026-10-01');
    const to = new Date('2026-11-01');
    await expect(new IcsCalendarProvider(cfg).fetchEvents(from, to)).rejects.toThrow();
    await expect(new CalDavCalendarProvider(cfg).fetchEvents(from, to)).rejects.toThrow();
  });
});
