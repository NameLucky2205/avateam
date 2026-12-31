import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { aiRouter } from '../src/ai/agents.js';
import { pool } from '../src/db.js';
import { testActorId } from './task-fixture.js';

const SLOW = { timeout: 60000 };

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = { userId: actorId, accountId: 1, role: 'owner', login: 'tester', isStaff: true } as never;
  next();
});
app.use('/api', aiRouter);
app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(err?.status ?? 500).json({ error: err?.message ?? 'error' });
});

let server: Server;
let base = '';
let actorId = 1;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['AI_PROVIDER', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL'] as const;
let sentBodies: Array<Record<string, unknown>> = [];

function gatewaySays(...contents: string[]): void {
  const realFetch = globalThis.fetch;
  let step = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    if (!String(url).includes('gateway.test')) return realFetch(url, init);
    sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const content = contents[Math.min(step, contents.length - 1)] ?? '';
    step += 1;
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }));
}

async function ask(prompt: string) {
  const res = await fetch(base + '/api/ai/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt }),
  });
  return { status: res.status, body: await res.json() as { actions?: Array<{ proposalId?: number; tool: string }> } };
}

async function insertProposal(tool: string, args: Record<string, unknown>): Promise<number> {
  const rows = (await pool.query(
    "INSERT INTO ai_action_proposals (account_id, user_id, tool, args, args_hash, preview, expires_at, provider, model) VALUES (1, $1, $2, $3::jsonb, 'test', '{}'::jsonb, now() + interval '1 day', 'openai-compatible', 'main') RETURNING id",
    [actorId, tool, JSON.stringify(args)],
  )).rows;
  return Number(rows[0].id);
}

async function logsFor(proposalId: number) {
  return (await pool.query(
    'SELECT tool_name, source, decision, proposal_id, summary, provider, model, user_id FROM mcp_action_log WHERE proposal_id = $1 ORDER BY id',
    [proposalId],
  )).rows as Array<Record<string, unknown>>;
}

beforeAll(async () => {
  actorId = await testActorId();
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
});

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.AI_PROVIDER = 'openai-compatible';
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_BASE_URL = 'http://gateway.test/llm/v1';
  process.env.AI_MODEL = 'main';
  sentBodies = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

describe('единый исполнитель и журнал ассистента (#788)', () => {
  it('читающий вызов ассистента пишется в mcp_action_log', SLOW, async () => {
    const before = Number((await pool.query("SELECT COALESCE(MAX(id), 0) AS id FROM mcp_action_log")).rows[0].id);
    gatewaySays(
      '<tool_call>{"name": "list_object_types", "arguments": {}}</tool_call>',
      'В системе есть типы записей.',
    );
    const { status } = await ask('Какие типы записей у нас есть?');
    expect(status).toBe(200);
    const rows = (await pool.query(
      'SELECT tool_name, source, user_id, summary FROM mcp_action_log WHERE id > $1 AND source = $2 ORDER BY id',
      [before, 'assistant'],
    )).rows;
    expect(rows.some((r: { tool_name: string }) => r.tool_name === 'list_object_types')).toBe(true);
    expect(rows.every((r: { user_id: string | number }) => Number(r.user_id) === actorId)).toBe(true);
  });

  it('предложение и подтверждение есть в журнале, секреты вычищены', SLOW, async () => {
    const title = 'QA-TEST-788-' + Date.now();
    gatewaySays(
      '<tool_call>{"name": "create_record", "arguments": {"objectTypeKey": "task", "title": "' + title + '", "assigneeIds": [' + actorId + '], "dueAt": "2026-10-02T12:00:00Z"}}</tool_call>',
    );
    const { body } = await ask('Создай задачу ' + title);
    const proposalId = body.actions?.[0]?.proposalId;
    expect(proposalId).toEqual(expect.any(Number));
    const proposed = await logsFor(proposalId!);
    expect(proposed.some((r) => r.decision === 'proposed')).toBe(true);

    const secretId = await insertProposal('add_comment', {
      recordId: 1,
      text: 'ok',
      apiKey: 'sk-secret-value-788',
      authorization: 'Bearer super-secret-token',
    });
    const confirm = await fetch(base + '/api/ai/act', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proposalId: secretId }),
    });
    // комментарий может не выполниться без записи, но журнал решения должен быть
    expect([200, 400, 403, 404]).toContain(confirm.status);
    const confirmed = await logsFor(secretId);
    expect(confirmed.length).toBeGreaterThan(0);
    const blob = JSON.stringify(confirmed);
    expect(blob).not.toContain('sk-secret-value-788');
    expect(blob).not.toContain('super-secret-token');
    expect(blob.toLowerCase()).not.toContain('bearer super-secret');
  });

  it('отклонённое действие есть в журнале', SLOW, async () => {
    const id = await insertProposal('add_comment', { recordId: 1, text: 'нет' });
    const res = await fetch(base + '/api/ai/act', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proposalId: id, decision: 'reject' }),
    });
    expect(res.status).toBe(200);
    const rows = await logsFor(id);
    expect(rows.some((r) => r.decision === 'rejected' && r.source === 'assistant')).toBe(true);
  });
});
