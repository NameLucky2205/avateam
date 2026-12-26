import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import type { Role } from '../auth/sessions.js';

const state = vi.hoisted(() => ({
  auth: {
    sessionId: 1,
    accountId: 1,
    userId: 5,
    login: 'l2',
    name: 'Support L2',
    role: 'member' as Role,
    isStaff: true,
  },
  visible: true,
  typeKey: 'ticket' as string | null,
  allowed: new Set<string>(['ticket:edit', 'task:create']),
  handleRefusal: null as string | null,
  ticketStatusKey: 'in_progress' as string | null,
  hasWaitingStatus: true,
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  setStatusCalls: [] as Array<{ recordId: number; statusKey: string }>,
  emits: [] as unknown[],
  escalatedByTicket: new Map<number, number>(),
  nextTaskId: 777,
  nextLinkId: 888,
  rowLocks: new Map<number, Promise<void>>(),
}));

async function acquireTicketLock(ticketId: number, releases: Array<() => void>): Promise<void> {
  const prev = state.rowLocks.get(ticketId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  state.rowLocks.set(ticketId, prev.then(() => current));
  releases.push(release);
  await prev;
}

function makeTxClient(releases: Array<() => void>) {
  return {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      state.queries.push({ sql, params });
      if (sql.includes('FOR UPDATE OF r') && sql.includes('status_set_id')) {
        await acquireTicketLock(Number(params[0]), releases);
        return {
          rowCount: 1,
          rows: [{
            id: Number(params[0]),
            title: 'Не работает экспорт отчёта',
            projectId: 7,
            teamId: 2,
            counterpartyId: 100,
            contactId: 101,
            typeKey: state.typeKey ?? 'ticket',
            statusSetId: 3,
            statusKey: state.ticketStatusKey,
            supportLine: 'l1',
          }],
        };
      }
      if (sql.includes('FOR UPDATE OF r') && sql.includes('support_line')) {
        await acquireTicketLock(Number(params[0]), releases);
        return {
          rowCount: 1,
          rows: [{ typeKey: state.typeKey ?? 'ticket', supportLine: 'l1' }],
        };
      }
      if (sql.includes("r.data->>'sourceTicketId'")) {
        const existingId = state.escalatedByTicket.get(Number(params[0]));
        return {
          rowCount: existingId != null ? 1 : 0,
          rows: existingId != null ? [{ id: existingId }] : [],
        };
      }
      if (sql.includes("ot.key = 'project'")) return { rowCount: 1, rows: [{ '?column?': 1 }] };
      if (sql.includes("ot.key = 'task'")) {
        return { rowCount: 1, rows: [{ id: 1, initialStatusId: 11, initialTimeLimit: null }] };
      }
      if (sql.includes('INSERT INTO records')) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        const id = state.nextTaskId++;
        const storedData = JSON.parse(String(params[9] ?? '{}')) as { sourceTicketId?: number };
        if (typeof storedData.sourceTicketId === 'number' && !state.escalatedByTicket.has(storedData.sourceTicketId)) {
          state.escalatedByTicket.set(storedData.sourceTicketId, id);
        }
        return { rowCount: 1, rows: [{ id }] };
      }
      if (sql.includes('INSERT INTO record_links')) return { rowCount: 1, rows: [{ id: state.nextLinkId++ }] };
      if (sql.includes("key = 'waiting'")) {
        return { rowCount: state.hasWaitingStatus ? 1 : 0, rows: state.hasWaitingStatus ? [{ '?column?': 1 }] : [] };
      }
      return { rowCount: 1, rows: [] };
    }),
  };
}

vi.mock('../db.js', async (orig) => ({
  ...await orig<typeof import('../db.js')>(),
  pool: { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) },
  tx: vi.fn(async <T>(fn: (c: ReturnType<typeof makeTxClient>) => Promise<T>) => {
    const releases: Array<() => void> = [];
    try {
      return await fn(makeTxClient(releases));
    } finally {
      for (const release of releases) release();
    }
  }),
}));
vi.mock('../metamodel.js', () => ({
  accountId: async () => 1,
  accountTimezone: async () => 'Europe/Moscow',
}));
vi.mock('../permissions.js', () => ({
  can: async (type: string, _role: Role, action: string) => state.allowed.has(`${type}:${action}`),
}));
vi.mock('../records.js', () => ({
  recordVisibleTo: async () => state.visible,
  setStatusInTransaction: async (_c: unknown, recordId: number, statusKey: string) => {
    state.setStatusCalls.push({ recordId, statusKey });
  },
}));
vi.mock('../channels/bots/reply.js', () => ({
  recordTypeKey: async () => state.typeKey,
}));
vi.mock('./rights.js', () => ({
  assertMayHandleTicket: async () => {
    if (state.handleRefusal) throw Object.assign(new Error(state.handleRefusal), { status: 403 });
  },
}));
vi.mock('../events.js', () => ({
  emit: async (_c: unknown, ev: unknown) => { state.emits.push(ev); },
}));
vi.mock('../teams.js', () => ({
  teamForNewRecord: async () => 2,
}));

const { helpdeskRouter } = await import('./routes.js');

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { ...state.auth };
    next();
  });
  app.use('/api', helpdeskRouter);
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
  state.auth = {
    sessionId: 1,
    accountId: 1,
    userId: 5,
    login: 'l2',
    name: 'Support L2',
    role: 'member',
    isStaff: true,
  };
  state.visible = true;
  state.typeKey = 'ticket';
  state.allowed = new Set(['ticket:edit', 'task:create']);
  state.handleRefusal = null;
  state.ticketStatusKey = 'in_progress';
  state.hasWaitingStatus = true;
  state.queries.length = 0;
  state.setStatusCalls.length = 0;
  state.emits.length = 0;
  state.escalatedByTicket.clear();
  state.nextTaskId = 777;
  state.nextLinkId = 888;
  state.rowLocks.clear();
});

async function post(path: string, body: unknown) {
  const r = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}

describe('POST /api/records/:id/escalate-dev', () => {
  it('creates separate Dev task, dev_intake_state, record_links, dual feed notes and pauses ticket SLA', async () => {
    const res = await post('/api/records/42/escalate-dev', {
      projectId: 9,
      severity: 'p1',
      summary: 'Падает при выгрузке XLSX',
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ taskId: 777, linkId: 888, ticketStatusKey: 'waiting' });

    const taskInsert = state.queries.find((q) => q.sql.includes('INSERT INTO records'));
    expect(taskInsert).toBeDefined();
    expect(taskInsert!.params[4]).toBe(9); // project_id
    const storedData = JSON.parse(String(taskInsert!.params[9]));
    expect(storedData).toMatchObject({ _dev: true, severity: 'p1', sourceTicketId: 42, slaSeverity: 'P1' });

    expect(state.queries.some((q) =>
      q.sql.includes('INSERT INTO dev_intake_state') && q.params[0] === 1 && q.params[1] === 777,
    )).toBe(true);
    expect(state.queries.some((q) =>
      q.sql.includes('INSERT INTO record_links') && q.params[0] === 42 && q.params[1] === 777,
    )).toBe(true);
    expect(state.queries.some((q) =>
      q.sql.includes('INSERT INTO record_actions') && q.params[0] === 42 && String(q.params[2]).includes('Передано в разработку → задача #777'),
    )).toBe(true);
    expect(state.queries.some((q) =>
      q.sql.includes('INSERT INTO record_actions') && q.params[0] === 777 && String(q.params[2]).includes('Создано из обращения #42'),
    )).toBe(true);
    expect(state.setStatusCalls).toEqual([{ recordId: 42, statusKey: 'waiting' }]);
    expect(state.emits).toHaveLength(1);
  });

  it('respects pauseTicketSla: false and keeps current ticket status', async () => {
    const res = await post('/api/records/42/escalate-dev', { pauseTicketSla: false });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ taskId: 777, linkId: 888, ticketStatusKey: 'in_progress' });
    expect(state.setStatusCalls).toEqual([]);
  });

  it('rejects non-ticket records with 400 and unauthorized actors with 403', async () => {
    state.typeKey = 'task';
    expect((await post('/api/records/42/escalate-dev', {})).status).toBe(400);

    state.typeKey = 'ticket';
    state.auth.isStaff = false;
    expect((await post('/api/records/42/escalate-dev', {})).status).toBe(403);

    state.auth.isStaff = true;
    state.allowed = new Set(['ticket:edit']); // missing task:create
    expect((await post('/api/records/42/escalate-dev', {})).status).toBe(403);

    state.allowed = new Set(['ticket:edit', 'task:create']);
    state.handleRefusal = 'Обращение ведёт другой оператор';
    expect((await post('/api/records/42/escalate-dev', {})).status).toBe(403);
  });

  it('rejects invalid severity with 400', async () => {
    expect((await post('/api/records/42/escalate-dev', { severity: 'p9' })).status).toBe(400);
  });

  it('returns 409 already_escalated with taskId on sequential duplicate escalation (#413)', async () => {
    const first = await post('/api/records/42/escalate-dev', { severity: 'p1' });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ taskId: 777, linkId: 888, ticketStatusKey: 'waiting' });

    const duplicate = await post('/api/records/42/escalate-dev', { severity: 'p1' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toEqual({
      error: 'Обращение уже передано в разработку: задача #777',
      code: 'already_escalated',
      taskId: 777,
    });
  });

  it('allows creating a second dev task when force: true is passed (#413)', async () => {
    const first = await post('/api/records/42/escalate-dev', {});
    expect(first.status).toBe(201);
    expect(first.body.taskId).toBe(777);

    const forced = await post('/api/records/42/escalate-dev', { force: true });
    expect(forced.status).toBe(201);
    expect(forced.body).toEqual({ taskId: 778, linkId: 889, ticketStatusKey: 'waiting' });
  });

  it('handles concurrent Promise.all escalations with one 201 and one 409 (#413)', async () => {
    const [r1, r2] = await Promise.all([
      post('/api/records/42/escalate-dev', { severity: 'p1' }),
      post('/api/records/42/escalate-dev', { severity: 'p1' }),
    ]);
    const sorted = [r1, r2].sort((a, b) => a.status - b.status);
    expect(sorted[0]!.status).toBe(201);
    expect(sorted[0]!.body).toEqual({ taskId: 777, linkId: 888, ticketStatusKey: 'waiting' });
    expect(sorted[1]!.status).toBe(409);
    expect(sorted[1]!.body).toEqual({
      error: 'Обращение уже передано в разработку: задача #777',
      code: 'already_escalated',
      taskId: 777,
    });
    expect(state.queries.filter((q) => q.sql.includes('INSERT INTO records'))).toHaveLength(1);
  });
});

describe('POST /api/records/:id/support-line', () => {
  it('updates data.support_line to l2 and logs audit note', async () => {
    const res = await post('/api/records/42/support-line', { line: 'l2', note: 'Нужен разбор логов БД' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, supportLine: 'l2' });

    const update = state.queries.find((q) => q.sql.includes("jsonb_set(COALESCE(data, '{}'::jsonb), '{support_line}'"));
    expect(update?.params).toEqual(['l2', 42, 1]);

    const note = state.queries.find((q) => q.sql.includes('INSERT INTO record_actions'));
    expect(String(note?.params[2])).toBe('Передано на 2-ю линию поддержки\nНужен разбор логов БД');
  });

  it('returns ticket to l1 with proper Russian audit message', async () => {
    const res = await post('/api/records/42/support-line', { line: 'l1' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, supportLine: 'l1' });

    const note = state.queries.find((q) => q.sql.includes('INSERT INTO record_actions'));
    expect(String(note?.params[2])).toBe('Возвращено на 1-ю линию поддержки');
  });

  it('rejects invalid line with 400 and non-ticket with 400', async () => {
    expect((await post('/api/records/42/support-line', { line: 'l3' })).status).toBe(400);
    state.typeKey = 'deal';
    expect((await post('/api/records/42/support-line', { line: 'l2' })).status).toBe(400);
  });
});
