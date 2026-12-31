import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { aiRouter } from '../src/ai/agents.js';
import { findChatTool } from '../src/ai/chat-tools.js';
import { pool } from '../src/db.js';

const SLOW = { timeout: 30000 };

let owner = 0;
let stranger = 0;
let acc = 1;
let currentUser = 0;

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = { userId: currentUser, accountId: acc, role: 'owner', login: 'tester', isStaff: true } as never;
  next();
});
app.use('/api', aiRouter);
app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(err?.status ?? 500).json({ error: err?.message ?? 'error' });
});

let server: Server;
let base = '';

async function proposal(userId: number, tool: string, args: Record<string, unknown>, expires = "now() + interval '1 day'"): Promise<number> {
  const rows = (await pool.query(
    "INSERT INTO ai_action_proposals (account_id, user_id, tool, args, args_hash, preview, expires_at) VALUES ($1, $2, $3, $4::jsonb, 'test', '{}'::jsonb, " + expires + ") RETURNING id",
    [acc, userId, tool, JSON.stringify(args)],
  )).rows;
  return Number(rows[0].id);
}

const act = (body: unknown) => fetch(`${base}/api/ai/act`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

beforeAll(async () => {
  acc = Number((await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id);
  owner = Number((await pool.query('SELECT id FROM users WHERE account_id = $1 ORDER BY id LIMIT 1', [acc])).rows[0].id);
  stranger = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash)
     VALUES ($1, $2, 'QA', 'Чужой', 'member', 'staff', 'active', 'x') RETURNING id`,
    [acc, `qa-787-${Date.now()}`],
  )).rows[0].id);
  currentUser = owner;
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.query('DELETE FROM ai_action_proposals WHERE user_id = $1 OR user_id = $2', [owner, stranger]);
  await pool.query('DELETE FROM users WHERE id = $1', [stranger]);
});

describe('предложения изменений на сервере (#787)', () => {
  it('подмена tool и args в запросе не меняет исполняемое действие', SLOW, async () => {
    currentUser = owner;
    const handler = vi.spyOn(findChatTool('add_comment')!, 'handler').mockResolvedValue({ ok: true });
    const id = await proposal(owner, 'add_comment', { recordId: 5, text: 'из предложения' });
    const res = await act({ proposalId: id, tool: 'create_record', args: { title: 'подмена' } });
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0]?.[0]).toEqual({ recordId: 5, text: 'из предложения' });
    handler.mockRestore();
  });

  it('два одновременных подтверждения дают одно выполнение и один 409', SLOW, async () => {
    currentUser = owner;
    let calls = 0;
    const handler = vi.spyOn(findChatTool('add_comment')!, 'handler').mockImplementation(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 80));
      return { ok: true };
    });
    const id = await proposal(owner, 'add_comment', { recordId: 5, text: 'один раз' });
    const [a, b] = await Promise.all([act({ proposalId: id }), act({ proposalId: id })]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(calls).toBe(1);
    handler.mockRestore();
  });

  it('чужое предложение недоступно', SLOW, async () => {
    const handler = vi.spyOn(findChatTool('add_comment')!, 'handler').mockResolvedValue({ ok: true });
    const id = await proposal(owner, 'add_comment', { recordId: 5, text: 'чужое' });
    currentUser = stranger;
    const res = await act({ proposalId: id });
    expect(res.status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
    currentUser = owner;
    handler.mockRestore();
  });

  it('истёкшее предложение отклоняется', SLOW, async () => {
    currentUser = owner;
    const handler = vi.spyOn(findChatTool('add_comment')!, 'handler').mockResolvedValue({ ok: true });
    const id = await proposal(owner, 'add_comment', { recordId: 5, text: 'поздно' }, "now() - interval '1 minute'");
    const res = await act({ proposalId: id });
    expect(res.status).toBe(410);
    expect(handler).not.toHaveBeenCalled();
    const status = (await pool.query('SELECT status FROM ai_action_proposals WHERE id = $1', [id])).rows[0].status;
    expect(status).toBe('expired');
    handler.mockRestore();
  });

  it('отклонение сохраняется и повторное подтверждение не исполняет', SLOW, async () => {
    currentUser = owner;
    const handler = vi.spyOn(findChatTool('add_comment')!, 'handler').mockResolvedValue({ ok: true });
    const id = await proposal(owner, 'add_comment', { recordId: 5, text: 'нет' });
    const rejected = await act({ proposalId: id, decision: 'reject' });
    expect(rejected.status).toBe(200);
    const again = await act({ proposalId: id });
    expect(again.status).toBe(409);
    expect(handler).not.toHaveBeenCalled();
    const status = (await pool.query('SELECT status FROM ai_action_proposals WHERE id = $1', [id])).rows[0].status;
    expect(status).toBe('rejected');
    handler.mockRestore();
  });

  it('отказ обработчика из-за прав помечает предложение failed и не исполняет повторно', SLOW, async () => {
    currentUser = owner;
    const handler = vi.spyOn(findChatTool('add_comment')!, 'handler').mockRejectedValue(Object.assign(new Error('Нет прав'), { status: 403 }));
    const id = await proposal(owner, 'add_comment', { recordId: 5, text: 'права' });
    const res = await act({ proposalId: id });
    expect(res.status).toBe(403);
    const status = (await pool.query('SELECT status FROM ai_action_proposals WHERE id = $1', [id])).rows[0].status;
    expect(status).toBe('failed');
    const again = await act({ proposalId: id });
    expect(again.status).toBe(409);
    expect(handler).toHaveBeenCalledTimes(1);
    handler.mockRestore();
  });

  it('запрос без proposalId не исполняет инструмент', SLOW, async () => {
    currentUser = owner;
    const handler = vi.spyOn(findChatTool('add_comment')!, 'handler').mockResolvedValue({ ok: true });
    const res = await act({ tool: 'add_comment', args: { recordId: 5, text: 'клиент' } });
    expect(res.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    handler.mockRestore();
  });
});
