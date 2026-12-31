import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { aiRouter } from '../src/ai/agents.js';
import { findChatTool } from '../src/ai/chat-tools.js';
import { pool } from '../src/db.js';

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = { userId: 1, accountId: 1, role: 'member', login: 'tester', name: 'Тест', isStaff: true } as never;
  next();
});
app.use('/api', aiRouter);
app.use((err: { status?: number; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(err.status ?? 500).json({ error: err.message });
});
let server: Server;
let base: string;
beforeAll(async () => {
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });

async function proposal(tool: string, args: Record<string, unknown>): Promise<number> {
  const rows = (await pool.query(
    "INSERT INTO ai_action_proposals (account_id, user_id, tool, args, args_hash, preview, expires_at) VALUES (1, 1, $1, $2::jsonb, 'test', '{}'::jsonb, now() + interval '1 day') RETURNING id",
    [tool, JSON.stringify(args)],
  )).rows;
  return Number(rows[0].id);
}

const act = (body: unknown) => fetch(`${base}/api/ai/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('action confirmation boundary', () => {
  it('rejects old proposals before calling the write handler', async () => {
    const handler = vi.spyOn(findChatTool('create_record')!, 'handler').mockResolvedValue({ id: 99 });
    const response = await act({ tool: 'create_record', args: { dueAt: '2023-10-27T00:00:00Z', assigneeIds: '[107]' } });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('proposalId');
    expect(handler).not.toHaveBeenCalled();
  });
  it('normalizes approved input and preserves the authenticated viewer', async () => {
    const handler = vi.spyOn(findChatTool('create_record')!, 'handler').mockResolvedValue({ id: 99 });
    const proposalId = await proposal('create_record', { objectTypeKey: 'task', title: '123', data: '{"priority":2}', assigneeIds: '[17]', dueAt: '2026-10-02T23:59:00Z' });
    const response = await act({ proposalId, tool: 'create_record', args: { title: 'подмена' } });
    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ title: '123', data: { priority: 2 }, assigneeIds: [17] }), { userId: 1, role: 'member', isStaff: true });
  });
  it('rejects malformed arrays as 400, before any write', async () => {
    const handler = vi.spyOn(findChatTool('create_record')!, 'handler').mockResolvedValue({ id: 99 });
    const proposalId = await proposal('create_record', { assigneeIds: '[not-json]' });
    const response = await act({ proposalId });
    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });
  it('rejects run_analysis as 400 because it is not a confirmable write action', async () => {
    const proposalId = await proposal('run_analysis', { code: 'return 1;' });
    const response = await act({ proposalId });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('run_analysis');
  });
});
