import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

const state = vi.hoisted(() => ({
  recordTypeKey: 'ticket',
  moveCalled: 0,
}));

vi.mock('../records.js', () => ({
  getRecord: async (id: number) => ({ id, objectTypeKey: state.recordTypeKey }),
  assertMayChangeTask: async () => undefined,
  rightsOfViewer: async () => ({}),
}));
vi.mock('../helpdesk/rights.js', () => ({
  assertMayHandleTicket: async () => undefined,
}));
vi.mock('../dev/boards.js', async (orig) => ({
  ...await orig<typeof import('../dev/boards.js')>(),
  assertColumnAccess: async () => 10,
  assertBoardAccess: async () => undefined,
  moveRecord: async () => {
    state.moveCalled += 1;
    return { ok: true };
  },
}));

const { boardsRouter } = await import('./boards-routes.js');

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { sessionId: 1, accountId: 1, userId: 7, login: 'dev', name: 'Dev', role: 'admin', isStaff: true };
    next();
  });
  app.use('/api', boardsRouter);
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(err instanceof ZodError ? 400 : err.status ?? 500).json({ error: err.message });
  };
  app.use(errors);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  state.recordTypeKey = 'ticket';
  state.moveCalled = 0;
});

async function move(recordId: number) {
  const r = await fetch(`${base}/api/boards/move`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recordId, columnId: 2 }),
  });
  return { status: r.status, body: await r.json() };
}

describe('POST /api/boards/move — strict entity separation (ticket vs task)', () => {
  it('rejects ticket records with HTTP 400 and clear Russian message', async () => {
    state.recordTypeKey = 'ticket';
    const res = await move(123);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: 'На доску разработки можно добавлять только задачи. Для передачи обращения используйте «В разработку».',
    });
    expect(state.moveCalled).toBe(0);
  });

  it('rejects other non-task records (e.g. deal) with HTTP 400', async () => {
    state.recordTypeKey = 'deal';
    const res = await move(124);
    expect(res.status).toBe(400);
    expect(state.moveCalled).toBe(0);
  });

  it('allows task records to move onto Dev boards', async () => {
    state.recordTypeKey = 'task';
    const res = await move(125);
    expect(res.status).toBe(200);
    expect(state.moveCalled).toBe(1);
  });
});
