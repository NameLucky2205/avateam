import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  approveSignupRequest: vi.fn(),
}));

vi.mock('./db.js', () => ({ pool: { query: vi.fn() }, tx: vi.fn() }));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC', forgetTimezoneCache: vi.fn() }));
vi.mock('./signup-requests.js', () => ({
  listSignupRequests: vi.fn(),
  approveSignupRequest: mocks.approveSignupRequest,
  rejectSignupRequest: vi.fn(),
}));

import { adminRouter } from './admin.js';

describe('POST /api/admin/signup-requests/:id/approve: запрет эскалации до owner (#649)', () => {
  let actorRole: 'owner' | 'admin' = 'admin';
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { userId: actorRole === 'owner' ? 1 : 2, accountId: 1, role: actorRole, login: actorRole, isStaff: true } as never;
    next();
  });
  app.use('/api', adminRouter);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ZodError) { res.status(400).json({ error: 'validation' }); return; }
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    res.status(status).json({ error: err instanceof Error ? err.message : 'err' });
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
    mocks.approveSignupRequest.mockReset();
    actorRole = 'admin';
  });

  it('отклоняет с 403 попытку admin одобрить заявку с ролью owner', async () => {
    const res = await fetch(`${base}/api/admin/signup-requests/7/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'owner', kind: 'staff' }),
    });
    expect(res.status).toBe(403);
    expect(mocks.approveSignupRequest).not.toHaveBeenCalled();
  });

  it('разрешает admin одобрить заявку с ролью member или admin', async () => {
    mocks.approveSignupRequest.mockResolvedValueOnce({ id: 50, login: 'u1', role: 'admin' });
    const res = await fetch(`${base}/api/admin/signup-requests/7/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'admin', kind: 'staff' }),
    });
    expect(res.status).toBe(201);
    expect(mocks.approveSignupRequest).toHaveBeenCalledWith(7, { role: 'admin', kind: 'staff' }, 2, 'admin');
  });

  it('разрешает owner одобрить заявку с ролью owner', async () => {
    actorRole = 'owner';
    mocks.approveSignupRequest.mockResolvedValueOnce({ id: 51, login: 'u2', role: 'owner' });
    const res = await fetch(`${base}/api/admin/signup-requests/7/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'owner', kind: 'staff' }),
    });
    expect(res.status).toBe(201);
    expect(mocks.approveSignupRequest).toHaveBeenCalledWith(7, { role: 'owner', kind: 'staff' }, 1, 'owner');
  });
});
