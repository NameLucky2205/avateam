import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

const query = vi.hoisted(() => vi.fn());
vi.mock('./db.js', () => ({ pool: { query }, bypassQuery: vi.fn() }));

import { sectionGate } from './sections.js';

describe('sectionGate: защита от обхода сменой регистра URL (#587)', () => {
  const app = express();
  app.use('/api', (req, _res, next) => {
    req.auth = { userId: 7, accountId: 1, role: 'member', login: 'member', isStaff: true } as never;
    next();
  }, sectionGate);
  app.get('/api/calendar/events', (_req, res) => res.json({ ok: true }));
  app.get('/api/calendar/accounts', (_req, res) => res.json({ ok: true }));
  app.get('/api/mail/threads', (_req, res) => res.json({ ok: true }));
  app.get('/api/projects/analytics', (_req, res) => res.json({ ok: true }));
  app.get('/api/overview', (_req, res) => res.json({ ok: true }));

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
    query.mockReset();
    query.mockResolvedValue({ rows: [{ role: 'member', sections: ['overview'] }] });
  });

  it.each([
    '/api/calendar/events',
    '/api/Calendar/events',
    '/api/CALENDAR/events',
    '/API/Calendar/events',
    '/api/Calendar/accounts',
    '/api/Mail/threads',
    '/api/Projects/Analytics',
  ])('отклоняет закрытый раздел с 403 при запросе %s', async (path) => {
    const res = await fetch(`${base}${path}`);
    expect(res.status).toBe(403);
  });

  it('пропускает открытый раздел даже в смешанном регистре', async () => {
    const res = await fetch(`${base}/api/Overview`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
  });
});
