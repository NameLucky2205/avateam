import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordSearchSchema } from '@avateam/shared';

const dbMocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  bypassQuery: vi.fn(),
  txQuery: vi.fn(),
  can: vi.fn(),
  hiddenFieldKeys: vi.fn(),
  recordVisibleTo: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: dbMocks.poolQuery },
  bypassQuery: dbMocks.bypassQuery,
  tx: async <T>(fn: (c: { query: typeof dbMocks.txQuery }) => Promise<T>): Promise<T> => fn({ query: dbMocks.txQuery }),
  runWithAccount: <T>(_acc: number, fn: () => T): T => fn(),
}));
vi.mock('../metamodel.js', () => ({
  accountId: async () => 1,
  accountTimezone: async () => 'UTC',
  getObjectTypeByKey: async () => null,
}));
vi.mock('../permissions.js', () => ({
  can: dbMocks.can,
  hiddenFieldKeys: dbMocks.hiddenFieldKeys,
  assertFieldsViewable: async () => {},
}));
vi.mock('../records.js', async (orig) => {
  const actual = await orig<typeof import('../records.js')>();
  return {
    ...actual,
    recordVisibleTo: dbMocks.recordVisibleTo,
  };
});
vi.mock('../security/login-guard.js', async (orig) => {
  const actual = await orig<typeof import('../security/login-guard.js')>();
  return { ...actual, recordAuthEvent: vi.fn() };
});
vi.mock('../account-settings-audit.js', () => ({
  auditPermissionChange: vi.fn(),
  changedSettingKeys: () => [],
  saveAccountSetting: vi.fn(),
}));
vi.mock('../notifications.js', () => ({
  notify: vi.fn(),
  notifyMany: vi.fn(),
}));

import { isNdaContract } from '../channels/helpdesk.js';
import { isTrustedGitLabBaseUrl } from '../dev/project-issue-sync.js';
import { closeGitLabIssueForRecord, isTrustedGitLabOrigin } from '../integrations/gitlab-issue-outbound.js';
import { assertPublicHost } from '../security/outbound-http.js';
import { openapiRouter } from '../openapi.js';
import { verifyState } from '../calendar/oauth.js';
import { buildAuthUrl, handleCallback } from '../email/mail-oauth.js';
import { syncAccount } from '../email/imap-ingest.js';
import { smtpProviderFromConfig } from '../email/provider.js';
import { createExternalAccount, sameTarget, updateExternalAccount } from '../email/external-accounts.js';
import { createImapAccount, updateImapAccount } from '../email/imap-accounts.js';
import { createMailbox, updateMailbox } from '../email/mail-account.js';
import {
  recordExtrasRouter,
  safeDownloadMime,
  sanitizeUploadedAttachmentMime,
} from '../routes/record-extras-routes.js';
import {
  overviewRecordsQuery,
  reportDrillSchema,
  reportsRouter,
} from '../routes/reports-routes.js';
import {
  canManageOwnedEntity,
  deleteReport,
  renameReport,
  updateReport,
  type ReportConfig,
} from '../reports.js';
import {
  addDashboardItem,
  deleteDashboard,
  removeDashboardItem,
  renameDashboard,
  setDashboardItemWidth,
} from '../dashboards.js';
import { createUser, createUserWithHash, PASSWORD_MIN_LEN, resetPassword, updateUser } from '../users.js';
import { createSignupRequest } from '../signup-requests.js';
import { isContractAutoLifecycleEnabled } from '../crm/lifecycle.js';
import { applyTicketDeadline } from '../helpdesk/sla.js';
import { setStatusInTransaction } from '../records/status.js';

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.can.mockResolvedValue(true);
  dbMocks.hiddenFieldKeys.mockResolvedValue(new Set());
  dbMocks.recordVisibleTo.mockResolvedValue(true);
  dbMocks.poolQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  dbMocks.bypassQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  dbMocks.txQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const SAMPLE_REPORT_CONFIG: ReportConfig = {
  objectTypeKey: 'task',
  dimension: { kind: 'status' },
  metric: { kind: 'count' },
  chartType: 'bar',
};

describe('P0/P1 аудит безопасности — целевые регрессионные проверки', () => {
  it('mail-oauth: поддельный нешифрованный base64url state отвергается до decryptSecret', async () => {
    const forged = Buffer.from(
      JSON.stringify({ acc: 1, user: 1, p: 'google', kind: 'mail', nonce: 'forged-1', exp: Date.now() + 60_000 }),
      'utf8',
    ).toString('base64url');
    await expect(handleCallback('google', 'fake-code', forged)).rejects.toMatchObject({ status: 400 });
  });

  it('mail-oauth: заблокированный/неактивный пользователь отвергается в handleCallback с 403', async () => {
    vi.stubEnv('GOOGLE_MAIL_CLIENT_ID', 'cid');
    vi.stubEnv('GOOGLE_MAIL_CLIENT_SECRET', 'csec');
    const authUrl = buildAuthUrl('google', 1, 77, 'mail').url;
    const state = new URL(authUrl).searchParams.get('state')!;
    dbMocks.bypassQuery.mockResolvedValueOnce({ rows: [{ accountId: 1, status: 'disabled' }] });
    await expect(handleCallback('google', 'code-123', state)).rejects.toMatchObject({ status: 403 });
    expect(dbMocks.bypassQuery).toHaveBeenCalledWith(
      expect.stringContaining('FROM users WHERE id = $1'),
      [77],
    );
  });

  it('calendar/oauth: в production без CALENDAR_OAUTH_SECRET и APP_ENCRYPTION_KEY падает без dev-fallback', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CALENDAR_OAUTH_SECRET', '');
    vi.stubEnv('APP_ENCRYPTION_KEY', '');
    expect(() => verifyState('abc.def')).toThrow(/CALENDAR_OAUTH_SECRET/);

    vi.stubEnv('APP_ENCRYPTION_KEY', 'prod-secret-value');
    expect(verifyState('abc.def')).toBeNull();
  });

  it('openapi: /api/docs без unpkg.com и в production закрыт для анонимов и member', async () => {
    const app = express();
    let authRole: 'owner' | 'member' | null = null;
    app.use((req, _res, next) => {
      if (authRole) {
        req.auth = {
          sessionId: 1, accountId: 1, userId: 1, login: 'u', name: 'U', role: authRole, isStaff: true,
        };
      }
      next();
    });
    app.use('/api', openapiRouter);
    const server: Server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const devDocs = await fetch(`${base}/api/docs`);
      expect(devDocs.status).toBe(200);
      const html = await devDocs.text();
      expect(html).not.toContain('unpkg.com');
      expect(html).toContain('/api/openapi.json');

      vi.stubEnv('NODE_ENV', 'production');
      authRole = null;
      expect((await fetch(`${base}/api/docs`)).status).toBe(401);
      expect((await fetch(`${base}/api/openapi.json`)).status).toBe(401);

      authRole = 'member';
      expect((await fetch(`${base}/api/docs`)).status).toBe(403);
      expect((await fetch(`${base}/api/openapi.json`)).status).toBe(403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('assertPublicHost блокирует localhost и частные/metadata адреса', async () => {
    vi.stubEnv('AVATEAM_TEST_ALLOW_PRIVATE_HTTP', '0');
    for (const host of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '::1', 'localhost']) {
      await expect(assertPublicHost(host)).rejects.toMatchObject({ status: 400 });
    }
  });

  it('SSRF-защита блокирует приватные хосты в IMAP/SMTP при сохранении и коннекте', async () => {
    vi.stubEnv('AVATEAM_TEST_ALLOW_PRIVATE_HTTP', '0');
    const viewer = { userId: 1, role: 'member' };

    await expect(createExternalAccount(viewer, { fromEmail: 'a@b.ru', smtpHost: '169.254.169.254' }))
      .rejects.toMatchObject({ status: 400 });
    await expect(updateExternalAccount(viewer, 1, { fromEmail: 'a@b.ru', smtpHost: '127.0.0.1' }))
      .rejects.toMatchObject({ status: 400 });
    await expect(createImapAccount(viewer, { imapHost: '10.0.0.1', imapUser: 'a@b.ru' }))
      .rejects.toMatchObject({ status: 400 });
    await expect(updateImapAccount(viewer, 1, { imapHost: 'localhost', imapUser: 'a@b.ru' }))
      .rejects.toMatchObject({ status: 400 });
    await expect(createMailbox(viewer, { email: 'a@b.ru', incomingHost: '192.168.1.1', outgoingHost: 'smtp.example.com' }))
      .rejects.toMatchObject({ status: 400 });
    await expect(updateMailbox(viewer, 1, { email: 'a@b.ru', incomingHost: '127.0.0.1', outgoingHost: '127.0.0.1' }))
      .rejects.toMatchObject({ status: 400 });

    const smtp = smtpProviderFromConfig({ host: '127.0.0.1', port: 25, secure: false, user: '', pass: '' });
    await expect(smtp.send({ from: 'a@b.ru', to: ['c@d.ru'], subject: 'x', text: 'y' }))
      .rejects.toMatchObject({ status: 400 });

    await expect(syncAccount({
      id: 1, accountId: 1, userId: 1, mailboxId: 1, imapHost: '169.254.169.254', imapPort: 993,
      imapUser: 'u', imapPass: 'p', useSsl: true, folder: 'INBOX', spamFolder: null,
      spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false, lastUid: 0, uidValidity: null,
      authType: 'password', lastSyncAt: null, supportLine: false, supportTeamId: null,
      sentFolder: null, sentLastUid: 0, sentUidValidity: null, appendSent: false,
    })).rejects.toMatchObject({ status: 400 });
  });

  it('GitLab outbound и sync не шлют GITLAB_TOKEN на чужой origin, ставят redirect: error и fail-closed в production', async () => {
    expect(isTrustedGitLabBaseUrl('https://evil.example', 'https://git.example.com')).toBe(false);
    expect(isTrustedGitLabBaseUrl('https://git.example.com/sub', 'https://git.example.com')).toBe(true);
    expect(isTrustedGitLabOrigin('https://evil.example', 'https://git.example.com')).toBe(false);
    expect(isTrustedGitLabOrigin('https://git.example.com', 'https://git.example.com')).toBe(true);

    // В production без GITLAB_URL — fail-closed (false) в обоих модулях.
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('GITLAB_URL', '');
    expect(isTrustedGitLabBaseUrl('https://git.example.com')).toBe(false);
    expect(isTrustedGitLabOrigin('https://git.example.com')).toBe(false);

    vi.stubEnv('GITLAB_URL', 'https://git.example.com');
    expect(isTrustedGitLabBaseUrl('https://git.example.com')).toBe(true);
    expect(isTrustedGitLabOrigin('https://git.example.com')).toBe(true);

    const fetchSpy = vi.fn<typeof fetch>();
    const blocked = await closeGitLabIssueForRecord(500, 'Причина', {
      accountId: async () => 1,
      findLinkAndBaseUrl: async () => ({ repoPath: 'a/b', issueIid: 1, baseUrl: 'https://evil.example' }),
      getToken: () => 'glpat-secret',
      fetchImpl: fetchSpy,
    });
    expect(blocked.synced).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    const fetchOk = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 201 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const ok = await closeGitLabIssueForRecord(500, 'Причина', {
      accountId: async () => 1,
      findLinkAndBaseUrl: async () => ({ repoPath: 'a/b', issueIid: 1, baseUrl: 'https://git.example.com' }),
      getToken: () => 'glpat-secret',
      fetchImpl: fetchOk,
    });
    expect(ok.synced).toBe(true);
    expect(fetchOk.mock.calls[0]?.[1]?.redirect).toBe('error');
    expect(fetchOk.mock.calls[1]?.[1]?.redirect).toBe('error');
  });

  it('Permissions-Policy, CORS_ORIGIN trim, nginx-security-headers.conf и .env.prod.example', () => {
    const serverSrc = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
    expect(serverSrc).toContain("res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')");
    expect(serverSrc).toMatch(/\.split\(','\)\s*\.map\(\(s\)\s*=>\s*s\.trim\(\)\)\s*\.filter\(Boolean\)/);

    const prodNginxUrl = new URL('../../../../deploy/nginx-security-headers.conf', import.meta.url);
    const ossNginxUrl = new URL('../../../../deploy-oss/nginx.conf', import.meta.url);
    const hasProdNginx = existsSync(prodNginxUrl);
    const nginxConf = readFileSync(hasProdNginx ? prodNginxUrl : ossNginxUrl, 'utf8');
    expect(nginxConf).toContain('server_tokens off;');
    if (hasProdNginx) {
      expect(nginxConf).toContain('includeSubDomains');
    }
    expect(nginxConf).toContain('Permissions-Policy');

    const prodEnvUrl = new URL('../../../../deploy/.env.prod.example', import.meta.url);
    const ossEnvUrl = new URL('../../../../.env.example', import.meta.url);
    const envExample = readFileSync(existsSync(prodEnvUrl) ? prodEnvUrl : ossEnvUrl, 'utf8');
    for (const key of ['CORS_ORIGIN=', 'WEB_URL=', 'CALENDAR_OAUTH_SECRET=', 'GITLAB_URL=']) {
      expect(envExample).toContain(key);
    }
  });

  it('magic bytes на загрузке вложений и безопасный allowlist MIME при скачивании', () => {
    const htmlBuf = Buffer.from('<html><script>alert(1)</script></html>');
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

    expect(sanitizeUploadedAttachmentMime('image/png', htmlBuf)).toBe('application/octet-stream');
    expect(sanitizeUploadedAttachmentMime('image/jpeg', svgBuf)).toBe('application/octet-stream');
    expect(sanitizeUploadedAttachmentMime('image/svg+xml', svgBuf)).toBe('application/octet-stream');
    expect(sanitizeUploadedAttachmentMime('text/html', htmlBuf)).toBe('application/octet-stream');
    expect(sanitizeUploadedAttachmentMime('image/png', pngBuf)).toBe('image/png');
    expect(sanitizeUploadedAttachmentMime('application/pdf', Buffer.from('%PDF-1.4'))).toBe('application/pdf');

    expect(safeDownloadMime('application/pdf')).toBe('application/pdf');
    expect(safeDownloadMime('image/png')).toBe('image/png');
    expect(safeDownloadMime('image/webp')).toBe('image/webp');
    expect(safeDownloadMime('text/plain; charset=utf-8')).toBe('text/plain');
    expect(safeDownloadMime('application/zip')).toBe('application/zip');
    expect(safeDownloadMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document'))
      .toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(safeDownloadMime('text/html')).toBe('application/octet-stream');
    expect(safeDownloadMime('image/svg+xml')).toBe('application/octet-stream');
    expect(safeDownloadMime('application/javascript')).toBe('application/octet-stream');
    expect(safeDownloadMime(null)).toBe('application/octet-stream');
  });

  it('POST /records/:id/tokens требует право edit по типу записи (403 без права)', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { sessionId: 1, accountId: 1, userId: 5, login: 'm', name: 'M', role: 'member', isStaff: true };
      next();
    });
    app.use('/api', recordExtrasRouter);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      dbMocks.recordVisibleTo.mockResolvedValueOnce(true);
      dbMocks.poolQuery.mockResolvedValueOnce({ rows: [{ key: 'task' }] });
      dbMocks.can.mockResolvedValueOnce(false);
      const res = await fetch(`${base}/api/records/42/tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokensIn: 100, tokensOut: 50 }),
      });
      expect(res.status).toBe(403);
      expect(dbMocks.can).toHaveBeenCalledWith('task', 'member', 'edit');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('PASSWORD_MIN_LEN = 10, отзыв сессий при смене пароля/деактивации и lower(login)', async () => {
    expect(PASSWORD_MIN_LEN).toBe(10);
    await expect(createUser({ login: 'u1', password: 'short1234', name: 'Test' })).rejects.toMatchObject({ status: 400 });
    await expect(resetPassword(7, 'short1234')).rejects.toMatchObject({ status: 400 });
    await expect(createSignupRequest({ login: 'u2', password: 'short1234', name: 'Test' })).rejects.toMatchObject({ status: 400 });

    // lower(login) при проверке дубля логина в users.ts и signup-requests.ts
    dbMocks.poolQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });
    await expect(createUserWithHash({ login: 'Admin', passwordHash: 'h', name: 'Test', createMailbox: false }))
      .rejects.toMatchObject({ status: 400 });
    expect(String(dbMocks.poolQuery.mock.calls[0]?.[0])).toContain('lower(login) = lower($2)');

    dbMocks.bypassQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 });
    await expect(createSignupRequest({ login: 'Admin', password: 'long-password-10', name: 'Test' }))
      .rejects.toMatchObject({ status: 409 });
    expect(String(dbMocks.bypassQuery.mock.calls[0]?.[0])).toContain('lower(login) = lower($1)');

    // Отзыв всех сессий пользователя при resetPassword
    dbMocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: 7 }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 2 });
    dbMocks.poolQuery.mockResolvedValueOnce({
      rows: [{
        id: 7, login: 'u7', name: 'U', surname: '', email: null, role: 'member', kind: 'staff',
        isStaff: true, status: 'active', mailbox: null, sections: null, description: '',
        phone: '', jobTitle: '', department: '', agentOwnerId: null, agentOwnerName: null,
        agentHost: '', agentModel: '', createdAt: '2026-01-01',
      }],
    });
    await resetPassword(7, 'very-secure-password');
    expect(dbMocks.txQuery).toHaveBeenCalledWith(
      'DELETE FROM sessions WHERE account_id = $1 AND user_id = $2',
      [1, 7],
    );

    // Отзыв всех сессий при деактивации пользователя через updateUser
    vi.clearAllMocks();
    dbMocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'active' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 7, login: 'u7', name: 'U', surname: '', email: null, role: 'member', kind: 'staff',
          isStaff: true, status: 'disabled', mailbox: null, sections: null, description: '',
          phone: '', jobTitle: '', department: '', agentOwnerId: null, agentOwnerName: null,
          agentHost: '', agentModel: '', createdAt: '2026-01-01',
        }],
      });
    dbMocks.txQuery
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'active', sections: null }] })
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'disabled', sections: null }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    await updateUser(7, { status: 'disabled' }, 'admin');
    expect(dbMocks.txQuery).toHaveBeenCalledWith(
      'DELETE FROM sessions WHERE account_id = $1 AND user_id = $2',
      [1, 7],
    );
  });

  it('sameTarget: допускает только совпадение хоста, порта и логина (без регистра и пробелов)', () => {
    const saved = { host: 'smtp.example.com', port: 465, user: 'User@Example.com' };
    expect(sameTarget({ host: ' SMTP.EXAMPLE.COM ', port: 465, user: 'user@example.com ' }, saved)).toBe(true);
    expect(sameTarget({ host: 'evil.example', port: 465, user: 'user@example.com' }, saved)).toBe(false);
    expect(sameTarget({ host: 'smtp.example.com', port: 587, user: 'user@example.com' }, saved)).toBe(false);
    expect(sameTarget({ host: 'smtp.example.com', port: 465, user: 'other@example.com' }, saved)).toBe(false);
  });

  it('PUT /api/reports/:id и ownership RBAC для отчётов и дашбордов + потолок page <= 10000', async () => {
    expect(canManageOwnedEntity(10, { userId: 10, role: 'member' })).toBe(true);
    expect(canManageOwnedEntity(10, { userId: 20, role: 'member' })).toBe(false);
    expect(canManageOwnedEntity(null, { userId: 20, role: 'member' })).toBe(false);
    expect(canManageOwnedEntity(10, { userId: 20, role: 'admin' })).toBe(true);
    expect(canManageOwnedEntity(null, { userId: 20, role: 'owner' })).toBe(true);

    // Чужой member получает 403 при попытке PUT / PATCH / DELETE чужого отчёта
    dbMocks.poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM reports WHERE account_id = $1')) {
        return { rows: [{ id: 5, name: 'R', config: SAMPLE_REPORT_CONFIG, createdBy: 10, shared: true, createdAt: '2026-01-01' }] };
      }
      if (sql.includes('SELECT id, created_by') || sql.includes('SELECT created_by')) {
        return { rows: [{ id: 5, createdBy: 10 }] };
      }
      if (sql.includes('SELECT 1 FROM reports')) return { rows: [], rowCount: 0 };
      if (sql.includes('UPDATE reports')) {
        return { rows: [{ id: 5, name: 'Обновлённый', config: SAMPLE_REPORT_CONFIG, createdBy: 10, shared: false, createdAt: '2026-01-01' }] };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(updateReport(5, { name: 'Хак', config: SAMPLE_REPORT_CONFIG, shared: false }, { userId: 20, role: 'member' }))
      .rejects.toMatchObject({ status: 403 });
    await expect(renameReport(5, 'Хак', 'member', 20)).rejects.toMatchObject({ status: 403 });
    await expect(deleteReport(5, 'member', 20)).rejects.toMatchObject({ status: 403 });

    // Владелец (автор) может обновить конфигурацию и shared через PUT /api/reports/:id без дублей
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { sessionId: 1, accountId: 1, userId: 10, login: 'author', name: 'A', role: 'member', isStaff: true };
      next();
    });
    app.use('/api', reportsRouter);
    app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.status ?? 500).json({ error: err.message });
    });
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const putRes = await fetch(`${base}/api/reports/5`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Обновлённый', config: SAMPLE_REPORT_CONFIG, shared: false }),
      });
      expect(putRes.status).toBe(200);
      expect(await putRes.json()).toMatchObject({ id: 5, name: 'Обновлённый', shared: false });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Чужой member получает 403 на всех мутациях чужого дашборда
    dbMocks.poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT created_by') || sql.includes('SELECT d.created_by')) {
        return { rows: [{ createdBy: 10 }] };
      }
      return { rows: [], rowCount: 0 };
    });
    const intruder = { userId: 20, role: 'member' as const };
    await expect(renameDashboard(1, 'Чужой', intruder)).rejects.toMatchObject({ status: 403 });
    await expect(deleteDashboard(1, undefined, intruder)).rejects.toMatchObject({ status: 403 });
    await expect(addDashboardItem(1, 5, 1, intruder)).rejects.toMatchObject({ status: 403 });
    await expect(setDashboardItemWidth(3, 2, intruder)).rejects.toMatchObject({ status: 403 });
    await expect(removeDashboardItem(3, intruder)).rejects.toMatchObject({ status: 403 });

    // Потолок page <= 10000 в reportDrillSchema и overviewRecordsQuery
    expect(reportDrillSchema.safeParse({ config: SAMPLE_REPORT_CONFIG, page: 10000 }).success).toBe(true);
    expect(reportDrillSchema.safeParse({ config: SAMPLE_REPORT_CONFIG, page: 10001 }).success).toBe(false);
    expect(overviewRecordsQuery.safeParse({ kind: 'pipeline', page: 10000 }).success).toBe(true);
    expect(overviewRecordsQuery.safeParse({ kind: 'pipeline', page: 10001 }).success).toBe(false);
  });

  it('CRM auto_lifecycle включён по умолчанию при наличии validUntil/end и выключается только явным false', () => {
    expect(isContractAutoLifecycleEnabled({ validUntil: '2026-12-31' }, null, null, 'UTC')).toBe(true);
    expect(isContractAutoLifecycleEnabled({ end: '2026-12-31' }, null, null, 'UTC')).toBe(true);
    expect(isContractAutoLifecycleEnabled({}, '2026-12-31T00:00:00Z', null, 'UTC')).toBe(true);
    expect(isContractAutoLifecycleEnabled({ end: '2026-12-31', auto_lifecycle: false }, null, null, 'UTC')).toBe(false);
    expect(isContractAutoLifecycleEnabled({ validUntil: '2026-12-31', auto_lifecycle: false }, null, null, 'UTC')).toBe(false);
    expect(isContractAutoLifecycleEnabled({}, null, null, 'UTC')).toBe(false);
  });

  it('SLA-пауза при переходе тикета в waiting и сдвиг дедлайна при возврате из waiting', async () => {
    // 1. applyTicketDeadline не перезаписывает дедлайн, пока тикет в waiting или на паузе
    const pausedClient = {
      query: vi.fn().mockResolvedValueOnce({
        rows: [{ typeKey: 'ticket', statusKey: 'waiting', limit: null, since: new Date(), level: null, pausedAt: new Date() }],
      }),
    };
    await applyTicketDeadline(pausedClient as never, 1, 100);
    expect(pausedClient.query).toHaveBeenCalledTimes(1);

    // 2. Переход в waiting фиксирует sla_paused_at без обнуления sla_deadline_at
    const pauseSqls: string[] = [];
    const pauseClient = {
      query: vi.fn(async (sql: string) => {
        pauseSqls.push(sql);
        if (sql.includes('SELECT r.status_id')) {
          return {
            rows: [{
              status_id: 2, status_key: 'in_progress', status_active: true, title: 'T', data: {},
              object_type_id: 3, team_id: null, due_at: null, parent_id: null,
              sla_deadline_at: new Date('2026-10-14T15:00:00Z'), sla_warning_at: new Date('2026-10-14T14:30:00Z'),
              sla_paused_at: null, sla_paused_seconds: 0, status_set_id: 1, type_key: 'ticket',
            }],
          };
        }
        if (sql.includes('SELECT id, key, name, active')) {
          return { rows: [{ id: 3, key: 'waiting', name: 'Ожидание', active: true, outcome: null, timeLimit: null }] };
        }
        if (sql.includes('INSERT INTO domain_events')) return { rows: [{ id: 1 }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
    };
    await setStatusInTransaction(pauseClient as never, 100, 'waiting', null, { system: true, silent: true });
    const pauseUpdate = pauseSqls.find((s) => s.includes('UPDATE records'))!;
    expect(pauseUpdate).toContain('sla_paused_at = COALESCE(sla_paused_at, now())');
    expect(pauseUpdate).not.toContain('sla_deadline_at =');

    // 3. Выход из waiting в тот же статус in_progress накапливает sla_paused_seconds,
    // обнуляет sla_paused_at и сдвигает sla_deadline_at по рабочему графику (#469)
    const resumeSqls: Array<{ sql: string; params?: unknown[] }> = [];
    const resumeClient = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        resumeSqls.push({ sql, params });
        if (sql.includes('SELECT r.status_id')) {
          return {
            rows: [{
              status_id: 3, status_key: 'waiting', status_active: true, title: 'T', data: {},
              object_type_id: 3, team_id: null, due_at: null, parent_id: null,
              sla_deadline_at: new Date('2026-10-14T15:00:00Z'), sla_warning_at: new Date('2026-10-14T14:30:00Z'),
              sla_paused_at: new Date('2026-10-14T12:00:00Z'), sla_paused_seconds: 600, status_set_id: 1, type_key: 'ticket',
            }],
          };
        }
        if (sql.includes('SELECT id, key, name, active')) {
          return { rows: [{ id: 2, key: 'in_progress', name: 'В работе', active: true, outcome: null, timeLimit: 240 }] };
        }
        if (sql.includes("payload->>'toKey' = 'waiting'")) {
          return { rows: [{ fromKey: 'in_progress', fromId: 2 }] };
        }
        if (sql.includes('RETURNING updated_at AS "resumedAt"')) {
          return { rows: [{ resumedAt: new Date('2026-10-14T14:00:00Z') }] };
        }
        if (sql.includes('INSERT INTO domain_events')) return { rows: [{ id: 2 }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
    };
    await setStatusInTransaction(resumeClient as never, 100, 'in_progress', null, { system: true, silent: true });
    const resumeUpdate = resumeSqls.find((q) => q.sql.includes('sla_paused_seconds ='))!.sql;
    expect(resumeUpdate).toContain('sla_paused_seconds = COALESCE(sla_paused_seconds, 0) +');
    expect(resumeUpdate).toContain('sla_paused_at = NULL');
    const deadlineShift = resumeSqls.find((q) => q.sql.includes('SET sla_deadline_at = $2'));
    expect(deadlineShift).toBeDefined();
    expect(deadlineShift!.params?.[1]).toBe('2026-10-14T17:00:00.000Z');
  });

  it('isNdaContract исключает NDA из SLA, не задевая коммерческие договоры', () => {
    expect(isNdaContract('NDA — ООО «Ромашка»', { kind: 'NDA' })).toBe(true);
    expect(isNdaContract('Соглашение о неразглашении конфиденциальной информации', {})).toBe(true);
    expect(isNdaContract('Договор №1', { kind: 'nda' })).toBe(true);
    expect(isNdaContract('НДА с партнёром', {})).toBe(true);

    expect(isNdaContract('Партнёрский договор — ООО «Альфа Безопасность»', { kind: 'Партнёрский договор' })).toBe(false);
    expect(isNdaContract('Стандартный договор сопровождения', { kind: 'Сопровождение' })).toBe(false);
    expect(isNdaContract('Договор аренды помещения', {})).toBe(false);
  });

  it('recordSearchSchema ограничивает page максимумом 10000', () => {
    expect(recordSearchSchema.safeParse({ page: 10000 }).success).toBe(true);
    expect(recordSearchSchema.safeParse({ page: 10001 }).success).toBe(false);
  });

  it('RC security hardening: CSP sandbox на inline-файлах, API_HOST, rate-limiters, JSON export header и dist certs', () => {
    const extrasSrc = readFileSync(new URL('../routes/record-extras-routes.ts', import.meta.url), 'utf8');
    expect(extrasSrc).toContain(`res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")`);

    const bugReportsSrc = readFileSync(new URL('../bug-reports.ts', import.meta.url), 'utf8');
    expect(bugReportsSrc).toContain(`res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")`);

    const serverSrc = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
    expect(serverSrc).toContain('process.env.API_HOST?.trim()');
    expect(serverSrc).toContain('server.listen(PORT, HOST, onListen)');

    const skillsSrc = readFileSync(new URL('../mcp/skills-routes.ts', import.meta.url), 'utf8');
    expect(skillsSrc).toContain('makeLimiter(60_000, 20)');

    const agentsSrc = readFileSync(new URL('../ai/agents.ts', import.meta.url), 'utf8');
    expect(agentsSrc).toContain('makeLimiter(60_000, 30)');
    expect(agentsSrc).not.toContain("res.setHeader('content-type', 'application/x-ndjson; charset=utf-8')");

    const buildSrc = readFileSync(new URL('../../scripts/build.mjs', import.meta.url), 'utf8');
    expect(buildSrc).toContain("copyFileSync(\n  join(certsSrc, 'russian-trusted-root-ca.pem')");
    expect(buildSrc).not.toContain('cpSync(certsSrc, certsDst');
  });
});
