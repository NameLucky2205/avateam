import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  bypassQuery: vi.fn(),
  txQuery: vi.fn(),
  poolQuery: vi.fn(),
  fetchMock: vi.fn(),
  accountId: 2,
}));

vi.mock('../db.js', () => ({
  bypassQuery: mocks.bypassQuery,
  runWithAccount: async (acc: number, fn: () => unknown) => {
    mocks.accountId = acc;
    return fn();
  },
  pool: { query: mocks.poolQuery },
  tx: async (fn: (db: { query: typeof mocks.txQuery }) => unknown) => fn({ query: mocks.txQuery }),
}));
vi.mock('../metamodel.js', () => ({
  accountId: async () => mocks.accountId,
  getObjectTypeByKey: async () => null,
}));
vi.mock('../records.js', () => ({
  recordReadScopeSql: () => '',
  recordVisibleTo: async () => true,
}));
vi.mock('../crm/meetings.js', () => ({
  validateMeetingCrm: vi.fn(),
  syncMeetingCrm: vi.fn(),
  assertMayDeleteMeeting: vi.fn(),
  meetingFieldPolicy: async () => ({
    location: { canView: true, canEdit: true },
    allDay: { canView: true, canEdit: true },
  }),
}));
vi.mock('../security/crypto.js', () => ({
  encryptSecret: (s: string) => `enc:${s}`,
  decryptSecret: (s: string) => s.replace(/^enc:/, ''),
}));

import { exchangeGoogleCode, googleOAuthAppConfig } from './google.js';
import { handleGoogleCallback, startGoogleOAuth } from './oauth.js';
import { upsertAccountWithConfig } from './model.js';

const viewer = { userId: 9, role: 'member' as const, isStaff: true };

beforeEach(() => {
  mocks.bypassQuery.mockReset();
  mocks.txQuery.mockReset();
  mocks.poolQuery.mockReset();
  mocks.fetchMock.mockReset();
  mocks.accountId = 2;
  vi.stubGlobal('fetch', mocks.fetchMock);
  vi.stubEnv('GOOGLE_CLIENT_ID', 'google-cid');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'google-csec');
  vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://erp.example.test/api/calendar/oauth/google/callback');
  vi.stubEnv('CALENDAR_OAUTH_SECRET', 'unit-test-secret');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function stateFor(v = viewer): string {
  return new URL(startGoogleOAuth(v).url).searchParams.get('state')!;
}

describe('Google Calendar OAuth: повторное подключение без дубликатов (#550)', () => {
  it('exchangeGoogleCode возвращает null вместо запасной строки, если userinfo не отдал email', async () => {
    mocks.fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response('server error', { status: 500 }));

    const tokens = await exchangeGoogleCode(googleOAuthAppConfig()!, 'code-1');
    expect(tokens.email).toBeNull();
    expect(tokens.accessToken).toBe('acc-1');
    expect(tokens.refreshToken).toBe('ref-1');
  });

  it('обновляет существующее подключение Google по email в транзакции, сохраняя имя и цвет и сбрасывая снимки', async () => {
    mocks.fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ email: 'Alice@Gmail.com' }), { status: 200 }));

    mocks.bypassQuery.mockResolvedValueOnce({
      rows: [{ accountId: 5, role: 'member', isStaff: true, status: 'active' }],
    });

    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (/SELECT id FROM calendar_accounts/.test(sql)) return { rows: [{ id: 44 }] };
      if (/UPDATE calendar_accounts/.test(sql)) {
        return {
          rows: [{
            id: 44,
            provider: 'google',
            name: 'Мой рабочий Google',
            color: '#ff00aa',
            active: true,
            lastSyncAt: '2026-12-01T10:00:00.000Z',
            lastError: null,
            sync_revision: 3,
          }],
        };
      }
      return { rows: [], rowCount: 1 };
    });

    const result = await handleGoogleCallback('auth-code', stateFor());

    expect(result).toEqual({
      id: 44,
      provider: 'google',
      name: 'Мой рабочий Google',
      color: '#ff00aa',
      active: true,
      lastSyncAt: '2026-12-01T10:00:00.000Z',
      lastError: null,
    });

    const selectCall = mocks.txQuery.mock.calls.find(([sql]) => /SELECT id FROM calendar_accounts/.test(String(sql)));
    expect(selectCall).toBeDefined();
    expect(selectCall![0]).toContain("lower(btrim(config->>'email')) = lower($4)");
    expect(selectCall![0]).toContain('FOR UPDATE');
    expect(selectCall![1]).toEqual([5, 9, 'google', 'Alice@Gmail.com']);

    const updateCall = mocks.txQuery.mock.calls.find(([sql]) => /UPDATE calendar_accounts/.test(String(sql)));
    expect(updateCall).toBeDefined();
    expect(updateCall![0]).toContain('sync_revision = sync_revision + 1');
    expect(updateCall![0]).toContain('last_error = NULL');
    expect(updateCall![0]).toContain('active = true');
    expect(updateCall![0]).toContain("COALESCE(config->'calendar_id'");
    expect(updateCall![0]).not.toMatch(/\bname\s*=/);
    expect(updateCall![0]).not.toMatch(/\bcolor\s*=/);
    expect(updateCall![1]!.slice(0, 3)).toEqual([5, 9, 44]);
    expect(JSON.parse(String(updateCall![1]![3]))).toMatchObject({
      access_token: 'enc:new-access',
      refresh_token: 'enc:new-refresh',
      email: 'Alice@Gmail.com',
      calendar_id: 'primary',
    });

    const deleteSnapCall = mocks.txQuery.mock.calls.find(([sql]) => /DELETE FROM calendar_external_snapshots/.test(String(sql)));
    expect(deleteSnapCall).toBeDefined();
    expect(deleteSnapCall![1]).toEqual([5, 9, 44, 3]);

    expect(mocks.txQuery.mock.calls.some(([sql]) => /INSERT INTO calendar_accounts/.test(String(sql)))).toBe(false);
  });

  it('создаёт новое подключение при первом входе Google с этим email', async () => {
    mocks.fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: 'first-access', refresh_token: 'first-refresh', expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ email: 'new@gmail.com' }), { status: 200 }));

    mocks.bypassQuery.mockResolvedValueOnce({
      rows: [{ accountId: 5, role: 'member', isStaff: true, status: 'active' }],
    });

    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (/SELECT id FROM calendar_accounts/.test(sql)) return { rows: [] };
      if (/INSERT INTO calendar_accounts/.test(sql)) {
        return {
          rows: [{
            id: 77,
            provider: 'google',
            name: 'new@gmail.com',
            color: '#3d85c6',
            active: true,
            lastSyncAt: null,
            lastError: null,
          }],
        };
      }
      return { rows: [] };
    });

    const result = await handleGoogleCallback('auth-code', stateFor());
    expect(result).toMatchObject({ id: 77, provider: 'google', name: 'new@gmail.com' });
    expect(mocks.txQuery.mock.calls.some(([sql]) => /INSERT INTO calendar_accounts/.test(String(sql)))).toBe(true);
    expect(mocks.txQuery.mock.calls.some(([sql]) => /UPDATE calendar_accounts/.test(String(sql)))).toBe(false);
  });

  it('не объединяет подключения по запасному названию, когда Google не вернул email', async () => {
    mocks.fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: 'no-mail-access', refresh_token: 'no-mail-refresh', expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));

    mocks.bypassQuery.mockResolvedValueOnce({
      rows: [{ accountId: 5, role: 'member', isStaff: true, status: 'active' }],
    });

    mocks.txQuery.mockResolvedValueOnce({
      rows: [{
        id: 88,
        provider: 'google',
        name: 'Google Calendar',
        color: '#3d85c6',
        active: true,
        lastSyncAt: null,
        lastError: null,
      }],
    });

    const result = await handleGoogleCallback('auth-code', stateFor());
    expect(result).toMatchObject({ id: 88, name: 'Google Calendar' });
    expect(mocks.txQuery.mock.calls.some(([sql]) => /SELECT id FROM calendar_accounts/.test(String(sql)))).toBe(false);

    const insertCall = mocks.txQuery.mock.calls.find(([sql]) => /INSERT INTO calendar_accounts/.test(String(sql)));
    expect(insertCall).toBeDefined();
    expect(insertCall![1]![3]).toBe('Google Calendar');
    expect(JSON.parse(String(insertCall![1]![5]))).not.toHaveProperty('email');
  });

  it('upsertAccountWithConfig также игнорирует запасную строку без @ в matchEmail', async () => {
    mocks.txQuery.mockResolvedValueOnce({
      rows: [{
        id: 91, provider: 'google', name: 'Google Calendar', color: '#3d85c6',
        active: true, lastSyncAt: null, lastError: null,
      }],
    });

    await upsertAccountWithConfig(viewer, {
      provider: 'google',
      name: 'Google Calendar',
      config: { access_token: 'a', refresh_token: 'r' },
      matchEmail: 'Google Calendar',
    });

    expect(mocks.txQuery.mock.calls.some(([sql]) => /SELECT id FROM calendar_accounts/.test(String(sql)))).toBe(false);
    expect(mocks.txQuery.mock.calls.some(([sql]) => /INSERT INTO calendar_accounts/.test(String(sql)))).toBe(true);
  });

  it('отклоняет неподтверждённый email (verified_email: false) и не связывает с чужим подключением', async () => {
    mocks.fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: 'unver-access', refresh_token: 'unver-refresh', expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        email: 'victim@gmail.com', verified_email: false,
      }), { status: 200 }));

    const tokens = await exchangeGoogleCode(googleOAuthAppConfig()!, 'code-unverified');
    expect(tokens.email).toBeNull();

    mocks.fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: 'ver-access', refresh_token: 'ver-refresh', expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        email: 'verified@gmail.com', verified_email: true,
      }), { status: 200 }));

    const verified = await exchangeGoogleCode(googleOAuthAppConfig()!, 'code-verified');
    expect(verified.email).toBe('verified@gmail.com');

    // Через callback неподтверждённый email не должен искать существующий аккаунт по email.
    mocks.fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: 'cb-access', refresh_token: 'cb-refresh', expires_in: 3600,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        email: 'victim@gmail.com', verified_email: false,
      }), { status: 200 }));
    mocks.bypassQuery.mockResolvedValueOnce({
      rows: [{ accountId: 5, role: 'member', isStaff: true, status: 'active' }],
    });
    mocks.txQuery.mockResolvedValueOnce({
      rows: [{
        id: 95, provider: 'google', name: 'Google Calendar', color: '#3d85c6',
        active: true, lastSyncAt: null, lastError: null,
      }],
    });

    const acc = await handleGoogleCallback('code-unverified-cb', stateFor());
    expect(acc).toMatchObject({ id: 95, name: 'Google Calendar' });
    expect(mocks.txQuery.mock.calls.some(([sql]) => /SELECT id FROM calendar_accounts/.test(String(sql)))).toBe(false);
  });
});
