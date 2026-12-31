import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  bypassQuery: vi.fn(),
}));

vi.mock('../metamodel.js', () => ({
  accountId: mocks.accountId,
}));

import { securityRouter } from './routes.js';
import { ipMatchesCidrForTests } from './login-guard.js';

describe('securityRouter (#507 аудит входа, #506 IPv6 CIDR allowlist)', () => {
  const app = express();
  app.use(express.json());
  app.use('/api', securityRouter);
  app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message });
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
    mocks.accountId.mockResolvedValue(42);
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
  });

  it('#507: GET /api/security/audit?login=... фильтрует строго через account_id = $1 AND lower(login) = lower($2)', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ id: 1, login: 'alice@example.com', ip: '1.2.3.4', event: 'login_success', userAgent: 'UA', details: {}, createdAt: '2026-12-30T00:00:00.000Z' }],
    });

    const res = await fetch(`${base}/api/security/audit?login=Alice@Example.com&limit=25`);
    expect(res.status).toBe(200);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('WHERE account_id = $1 AND lower(login) = lower($2)');
    expect(sql).not.toMatch(/\bOR\b/i);
    expect(sql).not.toContain('account_id IS NULL');
    expect(params).toEqual([42, 'Alice@Example.com', 25]);
  });

  it('#507: GET /api/security/audit без login фильтрует строго по account_id = $1', async () => {
    const res = await fetch(`${base}/api/security/audit?limit=50`);
    expect(res.status).toBe(200);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('WHERE account_id = $1');
    expect(sql).not.toMatch(/\bOR\b/i);
    expect(sql).not.toContain('account_id IS NULL');
    expect(params).toEqual([42, 50]);
  });

  it('#506: POST /api/security/ip-allowlist принимает IPv6-подсеть, которая реально матчит адреса подсети', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ id: 7, cidr: '2001:db8::/32', label: 'Office IPv6', isActive: true, createdAt: '2026-12-30T00:00:00.000Z' }],
    });

    const res = await fetch(`${base}/api/security/ip-allowlist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cidr: '2001:db8::/32', label: 'Office IPv6' }),
    });
    expect(res.status).toBe(201);
    expect(ipMatchesCidrForTests('2001:db8::1', '2001:db8::/32')).toBe(true);
    expect(ipMatchesCidrForTests('2001:db9::1', '2001:db8::/32')).toBe(false);
  });

  it('#506: POST /api/security/ip-allowlist отклоняет некорректные маски IPv6/IPv4 с 400', async () => {
    for (const bad of ['2001:db8::/129', '192.168.1.0/33', '2001:db8:: /32', 'not-a-cidr']) {
      const res = await fetch(`${base}/api/security/ip-allowlist`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cidr: bad }),
      });
      expect(res.status, bad).toBe(400);
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
