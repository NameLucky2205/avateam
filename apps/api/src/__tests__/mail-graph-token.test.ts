import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Отправка с ящика Microsoft через Graph (жалоба владельца 03.11.2026): письмо
 * с user@outlook.example падало «Microsoft Graph: HTTP 401 InvalidAuthenticationToken —
 * The token could not be read». Graph получал ключ, выданный для outlook.office.com
 * (IMAP/SMTP), а Graph принимает только ключ своего ресурса graph.microsoft.com.
 */
const { query, fetchMock } = vi.hoisted(() => ({ query: vi.fn(), fetchMock: vi.fn() }));
vi.mock('../db.js', () => ({ bypassQuery: query }));
vi.mock('../security/crypto.js', () => ({
  isEncrypted: (s: string) => s.startsWith('enc:'),
  encryptSecret: (s: string) => `enc:${s}`,
  decryptSecret: (s: string) => s.replace(/^enc:/, ''),
}));
vi.mock('../http/fetch-timeout.js', () => ({ fetchWithTimeout: fetchMock }));

const OUTLOOK = 'https://outlook.office.com/';
const GRAPH_SEND = 'https://graph.microsoft.com/Mail.Send';

function tokenResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Тело последнего запроса к эндпоинту токенов. */
function lastTokenRequest(): URLSearchParams {
  const call = fetchMock.mock.calls.at(-1)!;
  return new URLSearchParams(String((call[1] as RequestInit).body));
}

async function oauth(): Promise<typeof import('../email/mail-oauth.js')> {
  vi.resetModules();
  return import('../email/mail-oauth.js');
}

beforeEach(() => {
  query.mockReset();
  fetchMock.mockReset();
  process.env.MS_MAIL_CLIENT_ID = 'test-client';
  process.env.MS_MAIL_TOKEN_URL = 'https://login.test/token';
  query.mockImplementation(async (sql: string) => (/^\s*SELECT/.test(sql)
    ? { rows: [{ p: 'microsoft', refresh: 'enc:refresh-1', access: 'enc:outlook-access', exp: new Date(Date.now() + 3_600_000).toISOString() }] }
    : { rows: [], rowCount: 1 }));
});

describe('ключ Microsoft Graph для отправки почты', () => {
  it('окно входа Microsoft просит согласие и на отправку через Graph', async () => {
    const { buildAuthUrl } = await oauth();
    const scope = new URL(buildAuthUrl('microsoft', 1, 1, 'mail').url).searchParams.get('scope')!;
    expect(scope).toContain(`${OUTLOOK}IMAP.AccessAsUser.All`);
    expect(scope).toContain(GRAPH_SEND);
    expect(scope).toContain('https://graph.microsoft.com/Mail.ReadWrite');
  });

  it('календарь и другие провайдеры не получают лишних прав', async () => {
    process.env.GOOGLE_MAIL_CLIENT_ID = 'g';
    process.env.GOOGLE_MAIL_CLIENT_SECRET = 's';
    const { buildAuthUrl } = await oauth();
    const calendar = new URL(buildAuthUrl('microsoft', 1, 1, 'calendar').url).searchParams.get('scope')!;
    expect(calendar).not.toContain('Mail.Send');
    const google = new URL(buildAuthUrl('google', 1, 1, 'mail').url).searchParams.get('scope')!;
    expect(google).not.toContain('graph.microsoft.com');
  });

  it('для Graph берёт отдельный ключ ресурса graph.microsoft.com, а не ключ IMAP', async () => {
    fetchMock.mockResolvedValue(tokenResponse({ access_token: 'graph-access', refresh_token: 'refresh-2', expires_in: 3600 }));
    const { graphAccessTokenFor } = await oauth();
    expect(await graphAccessTokenFor(7)).toBe('graph-access');
    const req = lastTokenRequest();
    expect(req.get('grant_type')).toBe('refresh_token');
    expect(req.get('refresh_token')).toBe('refresh-1');
    expect(req.get('scope')).toContain(GRAPH_SEND);
    expect(req.get('scope')).not.toContain(OUTLOOK);
    // Новый refresh_token сохраняется, ключ IMAP при этом не перезаписывается.
    const update = query.mock.calls.find(([sql]) => /UPDATE email_imap_accounts/.test(sql as string))!;
    expect(update[0]).not.toContain('oauth_access_token');
    expect(update[1]).toEqual([7, 'enc:refresh-2']);
  });

  it('повторная отправка в пределах срока ключа не ходит за новым ключом', async () => {
    fetchMock.mockResolvedValue(tokenResponse({ access_token: 'graph-access', expires_in: 3600 }));
    const { graphAccessTokenFor } = await oauth();
    await graphAccessTokenFor(7);
    await graphAccessTokenFor(7);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ящик, подключённый без согласия на Graph, просит переподключиться', async () => {
    fetchMock.mockResolvedValue(tokenResponse({
      error: 'invalid_grant',
      error_description: 'AADSTS65001: The user or administrator has not consented to use the application.',
    }, 400));
    const { graphAccessTokenFor } = await oauth();
    await expect(graphAccessTokenFor(7)).rejects.toThrow(/переподключите ящик/i);
  });

  it('в ошибке видна настоящая причина Microsoft — код и первая строка пояснения', async () => {
    fetchMock.mockResolvedValue(tokenResponse({
      error: 'invalid_grant',
      error_description: 'AADSTS70000: The request was denied because one or more scopes requested are unauthorized or expired.\r\nTrace ID: 1f2e',
    }, 400));
    const { graphAccessTokenFor } = await oauth();
    const err: unknown = await graphAccessTokenFor(7).catch((e: unknown) => e);
    const message = err instanceof Error ? err.message : '';
    expect(message).toMatch(/переподключите ящик/i);
    expect(message).toContain('invalid_grant: AADSTS70000: The request was denied');
    expect(message).not.toContain('Trace ID');
  });

  it('проверка после входа: null — ключ Graph выдан, иначе — причина отказа', async () => {
    const { probeGraphSend } = await oauth();
    fetchMock.mockResolvedValueOnce(tokenResponse({ access_token: 'graph-access', expires_in: 3600 }));
    expect(await probeGraphSend(7)).toBeNull();
    fetchMock.mockResolvedValueOnce(tokenResponse({ error: 'invalid_scope', error_description: 'AADSTS70011: bad scope' }, 400));
    expect(await probeGraphSend(8)).toContain('AADSTS70011');
  });

  it('Trace ID из пояснения Microsoft в текст ошибки не попадает', async () => {
    fetchMock.mockResolvedValue(tokenResponse({
      error: 'invalid_grant', error_description: 'AADSTS70000: The request was denied. Trace ID: 1631ab79-1f1e Correlation ID: x',
    }, 400));
    const { graphAccessTokenFor } = await oauth();
    const err: unknown = await graphAccessTokenFor(7).catch((e: unknown) => e);
    expect(err instanceof Error ? err.message : '').toContain('AADSTS70000: The request was denied.');
    expect(err instanceof Error ? err.message : '').not.toContain('Trace ID');
  });
});

/**
 * У личной учётной записи Microsoft refresh_token входа в почту годится только для
 * outlook.office.com: Graph отвечал AADSTS70000 (03.11.2026, после переподключения).
 * Поэтому у ящика свой refresh_token на Graph — его даёт второй вход «graph».
 */
describe('отдельный вход Microsoft для отправки через Graph', () => {
  const stateFor = (url: string): string => new URL(url).searchParams.get('state')!;

  it('вход «graph» просит только права Graph и подсказывает адрес ящика', async () => {
    const { buildAuthUrl } = await oauth();
    const u = new URL(buildAuthUrl('microsoft', 1, 1, 'graph', 'user@outlook.example').url);
    expect(u.searchParams.get('scope')).toContain(GRAPH_SEND);
    expect(u.searchParams.get('scope')).not.toContain(OUTLOOK);
    expect(u.searchParams.get('login_hint')).toBe('user@outlook.example');
  });

  it('после входа в почту Microsoft окно само ведёт на вход «graph»', async () => {
    const { buildAuthUrl, handleCallback } = await oauth();
    query.mockImplementation(async (sql: string) => {
      if (/FROM users WHERE id/.test(sql)) return { rows: [{ accountId: 1, status: 'active' }] };
      if (/SELECT id, smtp_account_id/.test(sql)) return { rows: [{ id: 10, smtpId: 3 }] };
      return { rows: [], rowCount: 1 };
    });
    const idToken = `x.${Buffer.from(JSON.stringify({ email: 'user@outlook.example' })).toString('base64url')}.y`;
    fetchMock.mockResolvedValue(tokenResponse({ access_token: 'outlook-access', refresh_token: 'rt-mail', id_token: idToken }));
    const res = await handleCallback('microsoft', 'code-1', stateFor(buildAuthUrl('microsoft', 1, 1, 'mail').url));
    expect(res.email).toBe('user@outlook.example');
    const next = new URL(res.next!);
    expect(next.searchParams.get('scope')).toContain(GRAPH_SEND);
    expect(next.searchParams.get('login_hint')).toBe('user@outlook.example');
  });

  it('вход «graph» сохраняет свой refresh_token у ящика, и отправка берёт ключ без нового запроса', async () => {
    const { buildAuthUrl, handleCallback, graphAccessTokenFor } = await oauth();
    query.mockImplementation(async (sql: string) => {
      if (/FROM users WHERE id/.test(sql)) return { rows: [{ accountId: 1, status: 'active' }] };
      if (/SELECT id FROM email_imap_accounts/.test(sql)) return { rows: [{ id: 10 }] };
      return { rows: [], rowCount: 1 };
    });
    const idToken = `x.${Buffer.from(JSON.stringify({ email: 'user@outlook.example' })).toString('base64url')}.y`;
    fetchMock.mockResolvedValue(tokenResponse({ access_token: 'graph-access', refresh_token: 'rt-graph', id_token: idToken, expires_in: 3600 }));
    const res = await handleCallback('microsoft', 'code-2', stateFor(buildAuthUrl('microsoft', 1, 1, 'graph').url));
    expect(res.sendWarning ?? null).toBeNull();
    expect(new URLSearchParams(String((fetchMock.mock.calls[0]![1] as RequestInit).body)).get('scope')).toContain(GRAPH_SEND);
    const save = query.mock.calls.find(([sql]) => /oauth_graph_refresh_token=\$2/.test(sql as string))!;
    expect(save[1]).toEqual([10, 'enc:rt-graph']);
    expect(await graphAccessTokenFor(10)).toBe('graph-access');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ключ Graph берётся по своему refresh_token ящика, а не по токену входа в почту', async () => {
    query.mockImplementation(async (sql: string) => (/^\s*SELECT/.test(sql)
      ? { rows: [{ p: 'microsoft', refresh: 'enc:rt-mail', graphRefresh: 'enc:rt-graph', access: null, exp: null }] }
      : { rows: [], rowCount: 1 }));
    fetchMock.mockResolvedValue(tokenResponse({ access_token: 'graph-access', refresh_token: 'rt-graph-2', expires_in: 3600 }));
    const { graphAccessTokenFor } = await oauth();
    await graphAccessTokenFor(10);
    expect(lastTokenRequest().get('refresh_token')).toBe('rt-graph');
    const update = query.mock.calls.find(([sql]) => /UPDATE email_imap_accounts/.test(sql as string))!;
    expect(update[0]).toContain('oauth_graph_refresh_token');
    expect(update[1]).toEqual([10, 'enc:rt-graph-2']);
  });
});

