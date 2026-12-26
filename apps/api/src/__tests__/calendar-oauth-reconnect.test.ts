import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { query, fetchMock } = vi.hoisted(() => ({ query: vi.fn(), fetchMock: vi.fn() }));
vi.mock('../db.js', () => ({ bypassQuery: query }));
vi.mock('../security/crypto.js', () => ({
  isEncrypted: (s: string) => s.startsWith('encrypted:'),
  encryptSecret: (s: string) => `encrypted:${s}`,
  decryptSecret: (s: string) => s.replace(/^encrypted:/, ''),
}));
vi.mock('../http/fetch-timeout.js', () => ({ fetchWithTimeout: fetchMock }));

beforeEach(() => {
  vi.resetModules();
  query.mockReset();
  fetchMock.mockReset();
  vi.stubEnv('MS_MAIL_CLIENT_ID', 'test-client');
});
afterEach(() => vi.unstubAllEnvs());

it('invalidates existing snapshots on Outlook reconnection while preserving tenant and owner scope', async () => {
  query.mockImplementation(async (sql: string) => {
    if (/FROM users WHERE id/.test(sql)) return { rows: [{ accountId: 2, status: 'active' }] };
    if (/SELECT id FROM calendar_accounts/.test(sql)) return { rows: [{ id: 12 }] };
    return { rows: [], rowCount: 1 };
  });
  const idToken = `x.${Buffer.from(JSON.stringify({ email: 'test@example.invalid' })).toString('base64url')}.y`;
  fetchMock.mockResolvedValue(new Response(JSON.stringify({
    access_token: 'access', refresh_token: 'refresh', id_token: idToken, expires_in: 3600,
  }), { status: 200 }));
  const { buildAuthUrl, handleCallback } = await import('../email/mail-oauth.js');
  const state = new URL(buildAuthUrl('microsoft', 2, 9, 'calendar').url).searchParams.get('state')!;
  await handleCallback('microsoft', 'test-code', state);
  const [sql, values] = query.mock.calls.find(([sql]) => /UPDATE calendar_accounts/.test(sql))!;
  expect(sql).toContain('sync_revision = sync_revision + 1');
  expect(sql).toContain('WHERE id = $1 AND account_id = $3 AND user_id = $4');
  expect(values.slice(2)).toEqual([2, 9]);
});
