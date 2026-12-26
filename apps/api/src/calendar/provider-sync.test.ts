import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../security/crypto.js', () => ({
  encryptSecret: (s: string) => `encrypted:${s}`,
  decryptSecret: (s: string) => s.replace(/^encrypted:/, ''),
}));

import { getCalendarProvider, type CalendarAccountRef } from './provider.js';

const from = new Date('2030-10-01T00:00:00Z');
const to = new Date('2030-11-01T00:00:00Z');
const fetchMock = vi.fn();
const response = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
const account = (provider: 'google' | 'outlook', config: Record<string, unknown>): CalendarAccountRef => ({
  id: 12, accountId: 2, userId: 9, syncRevision: 4, color: '#abc', provider, config,
});

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rowCount: 1, rows: [] });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('GOOGLE_CLIENT_ID', 'test-client');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'test-secret');
  vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://example.invalid/callback');
  vi.stubEnv('MS_MAIL_CLIENT_ID', 'test-client');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('calendar provider snapshot safety', () => {
  it('persists refreshed Google tokens using source revision, without invalidating it', async () => {
    fetchMock.mockResolvedValueOnce(response({ access_token: 'new-google-token', expires_in: 3600 }))
      .mockResolvedValueOnce(response({ items: [] }));
    const provider = getCalendarProvider(account('google', { refresh_token: 'encrypted:refresh', expiry: '2000-01-01' }));
    expect(await provider.fetchEvents(from, to)).toEqual([]);
    const [sql, values] = query.mock.calls[0]!;
    expect(sql).toContain('active = true AND sync_revision = $5');
    expect(sql).not.toContain('sync_revision = sync_revision +');
    expect(values.slice(2)).toEqual([2, 9, 4]);
    expect(JSON.parse(values[1])).toMatchObject({ access_token: 'encrypted:new-google-token' });
  });

  it('does not publish tokens or fetch events after the connection revision changes', async () => {
    query.mockResolvedValue({ rowCount: 0, rows: [] });
    fetchMock.mockResolvedValueOnce(response({ access_token: 'new-token', expires_in: 3600 }));
    const provider = getCalendarProvider(account('google', { refresh_token: 'encrypted:refresh' }));
    await expect(provider.fetchEvents(from, to)).rejects.toMatchObject({ code: 'CALENDAR_SOURCE_CHANGED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('accepts Outlook refresh-token rotation without changing the source revision', async () => {
    fetchMock.mockResolvedValueOnce(response({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 }))
      .mockResolvedValueOnce(response({ value: [] }));
    const provider = getCalendarProvider(account('outlook', { refreshToken: 'encrypted:old-refresh', expiry: '2000-01-01' }));
    expect(await provider.fetchEvents(from, to)).toEqual([]);
    expect(JSON.parse(query.mock.calls[0]![1][1])).toMatchObject({ accessToken: 'encrypted:new-access', refreshToken: 'encrypted:new-refresh' });
    expect(query.mock.calls[0]![1].slice(2)).toEqual([2, 9, 4]);
  });

  it('rejects a partial Google result instead of claiming a complete snapshot', async () => {
    fetchMock.mockResolvedValueOnce(response({ items: [], nextPageToken: 'more' }));
    const provider = getCalendarProvider(account('google', {
      access_token: 'valid', refresh_token: 'refresh', expiry: '2099-01-01',
    }));
    await expect(provider.fetchEvents(from, to)).rejects.toMatchObject({ code: 'CALENDAR_INCOMPLETE' });
  });

  it('rejects a partial Outlook result instead of following an unvalidated continuation URL', async () => {
    fetchMock.mockResolvedValueOnce(response({ value: [], '@odata.nextLink': 'https://example.invalid/next' }));
    const provider = getCalendarProvider(account('outlook', {
      accessToken: 'valid', refreshToken: 'refresh', expiry: '2099-01-01',
    }));
    await expect(provider.fetchEvents(from, to)).rejects.toMatchObject({ code: 'CALENDAR_INCOMPLETE' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('does not turn missing server-side Google configuration into empty success', async () => {
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    const provider = getCalendarProvider(account('google', { refresh_token: 'refresh' }));
    await expect(provider.fetchEvents(from, to)).rejects.toMatchObject({ code: 'CALENDAR_NOT_CONFIGURED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
