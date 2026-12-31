import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { aiRouter } from '../src/ai/agents.js';
import { pool } from '../src/db.js';
import { testActorId } from './task-fixture.js';

const SLOW = { timeout: 60000 };
let actorId = 1;
let otherId = 0;
let currentUser = 1;
let currentRole = 'owner';

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = { userId: currentUser, accountId: 1, role: currentRole, login: 'tester', isStaff: true } as never;
  next();
});
app.use('/api', aiRouter);
app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(err?.status ?? 500).json({ error: err?.message ?? 'error' });
});

let server: Server;
let base = '';
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['AI_PROVIDER', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL'] as const;

function gatewaySays(content: string): void {
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    if (!String(url).includes('gateway.test')) return realFetch(url, init);
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
}

beforeAll(async () => {
  actorId = await testActorId();
  currentUser = actorId;
  otherId = Number((await pool.query(
    "INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash) VALUES (1, $1, 'QA', 'TEST', 'member', 'staff', 'active', 'x') RETURNING id",
    ['qa-test-790-' + Date.now()],
  )).rows[0].id);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      base = 'http://127.0.0.1:' + (typeof addr === 'object' && addr ? addr.port : 0);
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.query('DELETE FROM ai_traces WHERE user_id = $1 OR user_id = $2', [actorId, otherId]);
  await pool.query('DELETE FROM users WHERE id = $1', [otherId]);
  await pool.query("DELETE FROM account_settings WHERE account_id = 1 AND key = 'ai.traces_enabled'");
});

beforeEach(() => {
  currentUser = actorId;
  currentRole = 'owner';
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.AI_PROVIDER = 'openai-compatible';
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_BASE_URL = 'http://gateway.test/llm/v1';
  process.env.AI_MODEL = 'main';
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

async function ask() {
  gatewaySays('QA-TEST ответ трассы');
  const res = await fetch(base + '/api/ai/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'QA-TEST вопрос трассы' }),
  });
  return { status: res.status, body: await res.json() as { traceId?: number; messageId?: number } };
}

describe('трассы и обратная связь (#790)', () => {
  it('без включения администратором трасса не пишется', SLOW, async () => {
    await pool.query("DELETE FROM account_settings WHERE account_id = 1 AND key = 'ai.traces_enabled'");
    const { body } = await ask();
    expect(body.traceId).toBeUndefined();
  });

  it('трасса пишется на ход, оценка привязана к сообщению, чужая трасса недоступна', SLOW, async () => {
    const set = await fetch(base + '/api/ai/traces/settings', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }),
    });
    expect(set.status).toBe(200);
    const { body } = await ask();
    expect(body.traceId).toEqual(expect.any(Number));
    const got = await fetch(base + '/api/ai/traces/' + body.traceId);
    expect(got.status).toBe(200);
    const trace = await got.json() as { prompt: string; answer: string; message_id: string };
    expect(trace.prompt).toContain('QA-TEST');
    expect(trace.answer).toContain('QA-TEST');

    const fb = await fetch(base + '/api/ai/messages/' + body.messageId + '/feedback', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rating: 'down', reason: 'QA-TEST причина' }),
    });
    expect(fb.status).toBe(200);
    const rated = (await pool.query('SELECT feedback_rating, feedback_reason, message_id FROM ai_traces WHERE id = $1', [body.traceId])).rows[0];
    expect(rated.feedback_rating).toBe('down');
    expect(Number(rated.message_id)).toBe(body.messageId);

    currentUser = otherId;
    currentRole = 'member';
    const foreign = await fetch(base + '/api/ai/traces/' + body.traceId);
    expect(foreign.status).toBe(404);
  });
});
