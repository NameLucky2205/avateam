import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { z } from 'zod';
import type { Server } from 'node:http';

const mocks = vi.hoisted(() => ({
  authenticateApiKey: vi.fn(),
  ingestSecurityVulnerabilities: vi.fn(),
  sectionsOfUser: vi.fn(),
  sectionAllowed: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: vi.fn() },
  runWithAccount: async <T>(_acc: number, fn: () => Promise<T>): Promise<T> => fn(),
}));

vi.mock('../permission-context.js', () => ({
  runWithPermissionRole: async <T>(_userId: number, fn: () => Promise<T>): Promise<T> => fn(),
  hasPermissionRole: () => false,
  runWithActorPermissions: <T>(_userId: number, fn: () => T): T => fn(),
}));

vi.mock('../mcp/auth.js', () => ({
  authenticateApiKey: mocks.authenticateApiKey,
  KEY_EXPIRED_MESSAGE: 'Срок действия ключа истёк',
}));

vi.mock('../sections.js', () => ({
  sectionsOfUser: mocks.sectionsOfUser,
  sectionAllowed: mocks.sectionAllowed,
}));

vi.mock('../dev/security-vulns.js', async (orig) => {
  const actual = await orig<typeof import('../dev/security-vulns.js')>();
  return {
    ...actual,
    ingestSecurityVulnerabilities: mocks.ingestSecurityVulnerabilities,
  };
});

import { devSecurityIngestRouter } from './dev-security-routes.js';
import { assertCanIngestVulnerabilities } from '../dev/security-vulns.js';

const PAYLOAD = {
  projectId: 62459,
  findings: [{ advisoryId: 'GHSA-test-519', packageName: 'lodash', severity: 'HIGH' }],
};

describe('POST /api/dev/security/vulnerabilities/ingest (#519): политика MCP-ключа и доступ к разделу dev', () => {
  const app = express();
  app.use(express.json());
  app.use('/api', devSecurityIngestRouter);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'validation_error' });
      return;
    }
    const e = err as { status?: number; message?: string };
    res.status(e.status ?? 500).json({ error: e.message });
  });

  let server: Server;
  let base = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sectionsOfUser.mockResolvedValue(null);
    mocks.sectionAllowed.mockReturnValue(true);
    mocks.ingestSecurityVulnerabilities.mockResolvedValue({
      created: 1,
      deduplicated: 0,
      skippedLowSeverity: 0,
      tasks: [{ id: 1001, advisoryId: 'GHSA-test-519', packageName: 'lodash', severity: 'P1', projectId: 62459, title: '[P1] lodash' }],
    });
  });

  it('отклоняет read-only MCP-ключ владельца с 403', async () => {
    mocks.authenticateApiKey.mockResolvedValue({
      ok: true,
      auth: {
        apiKeyId: 11,
        accountId: 1,
        viewer: { userId: 1, role: 'owner', isStaff: true },
        allowedTools: ['list_records', 'get_record'],
      },
    });

    const res = await fetch(`${base}/api/dev/security/vulnerabilities/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ro-key' },
      body: JSON.stringify(PAYLOAD),
    });
    expect(res.status).toBe(403);
    expect(mocks.ingestSecurityVulnerabilities).not.toHaveBeenCalled();
  });

  it('отклоняет MCP-ключ с пустым allowedTools или без create_record (например add_comment) с 403', async () => {
    for (const allowedTools of [[], ['add_comment']]) {
      mocks.authenticateApiKey.mockResolvedValue({
        ok: true,
        auth: {
          apiKeyId: 12,
          accountId: 1,
          viewer: { userId: 2, role: 'admin', isStaff: true },
          allowedTools,
        },
      });

      const res = await fetch(`${base}/api/dev/security/vulnerabilities/ingest`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': 'limited-key' },
        body: JSON.stringify(PAYLOAD),
      });
      expect(res.status).toBe(403);
    }
    expect(mocks.ingestSecurityVulnerabilities).not.toHaveBeenCalled();
  });

  it('отклоняет MCP-ключ администратора с закрытым разделом dev с 403', async () => {
    mocks.authenticateApiKey.mockResolvedValue({
      ok: true,
      auth: {
        apiKeyId: 13,
        accountId: 1,
        viewer: { userId: 2, role: 'admin', isStaff: true },
        allowedTools: ['create_record', 'get_record'],
      },
    });
    mocks.sectionsOfUser.mockResolvedValue(['tasks', 'crm']);
    mocks.sectionAllowed.mockReturnValue(false);

    const res = await fetch(`${base}/api/dev/security/vulnerabilities/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer admin-no-dev' },
      body: JSON.stringify(PAYLOAD),
    });
    expect(res.status).toBe(403);
    expect(mocks.sectionsOfUser).toHaveBeenCalledWith(2);
    expect(mocks.sectionAllowed).toHaveBeenCalledWith(['tasks', 'crm'], 'dev');
    expect(mocks.ingestSecurityVulnerabilities).not.toHaveBeenCalled();
  });

  it('пропускает MCP-ключ администратора с правом create_record и открытым разделом dev', async () => {
    mocks.authenticateApiKey.mockResolvedValue({
      ok: true,
      auth: {
        apiKeyId: 14,
        accountId: 1,
        viewer: { userId: 2, role: 'admin', isStaff: true },
        allowedTools: ['create_record', 'get_record'],
      },
    });

    const res = await fetch(`${base}/api/dev/security/vulnerabilities/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer admin-ok' },
      body: JSON.stringify(PAYLOAD),
    });
    expect(res.status).toBe(201);
    expect(mocks.ingestSecurityVulnerabilities).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 62459 }),
      { userId: 2, role: 'admin', isStaff: true },
      expect.objectContaining({ authKind: 'mcp', allowedTools: ['create_record', 'get_record'] }),
    );
  });

  it('assertCanIngestVulnerabilities (defense-in-depth): требует create_record для authKind=mcp', () => {
    const owner = { userId: 1, role: 'owner' as const, isStaff: true };
    expect(() => assertCanIngestVulnerabilities(owner, 'mcp')).toThrow();
    expect(() => assertCanIngestVulnerabilities(owner, 'mcp', [])).toThrow();
    expect(() => assertCanIngestVulnerabilities(owner, 'mcp', ['list_records'])).toThrow();
    expect(() => assertCanIngestVulnerabilities(owner, 'mcp', ['create_record'])).not.toThrow();
  });

  it('отклоняет OSV payload с чрезмерно большими вложенными массивами (400)', async () => {
    mocks.authenticateApiKey.mockResolvedValue({
      ok: true,
      auth: {
        apiKeyId: 15,
        accountId: 1,
        viewer: { userId: 2, role: 'admin', isStaff: true },
        allowedTools: ['create_record'],
      },
    });

    const oversizedResults = Array.from({ length: 51 }, () => ({ packages: [] }));
    const res1 = await fetch(`${base}/api/dev/security/vulnerabilities/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer admin-ok' },
      body: JSON.stringify({ results: oversizedResults }),
    });
    expect(res1.status).toBe(400);

    const oversizedAliases = Array.from({ length: 51 }, (_, i) => `CVE-2026-${i}`);
    const res2 = await fetch(`${base}/api/dev/security/vulnerabilities/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer admin-ok' },
      body: JSON.stringify({
        results: [{ packages: [{ vulnerabilities: [{ id: 'GHSA-1', aliases: oversizedAliases }] }] }],
      }),
    });
    expect(res2.status).toBe(400);
    expect(mocks.ingestSecurityVulnerabilities).not.toHaveBeenCalled();
  });
});
