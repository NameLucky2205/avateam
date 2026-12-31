import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  availableMcpTools: vi.fn(),
  runCodeInSandbox: vi.fn(),
  dbQuery: vi.fn(),
}));

vi.mock('./access-gate.js', () => ({
  availableMcpTools: mocks.availableMcpTools,
}));

vi.mock('./code-sandbox.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./code-sandbox.js')>()),
  runCodeInSandbox: mocks.runCodeInSandbox,
}));

vi.mock('../db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db.js')>()),
  runWithAccount: async <T>(_acc: number, fn: () => Promise<T>): Promise<T> => fn(),
}));

vi.mock('../permission-context.js', () => ({
  runWithPermissionRole: async <T>(_userId: number, fn: () => Promise<T>): Promise<T> => fn(),
}));

import { mcpSkillsRouter } from './skills-routes.js';
import { runCodeSkill, type CodeSkill } from './code-skills.js';

describe('MCP Code Mode Skills: политика организации и dryRun-счётчик', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { userId: 7, accountId: 1, role: 'member', login: 'dev', isStaff: true } as never;
    next();
  });
  app.use('/api', mcpSkillsRouter);
  app.use((err: { status?: number; code?: string; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message, code: err.code });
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
  });

  it('отклоняет все маршруты /api/mcp/skills* кодом 403, если политика организации запрещает MCP', async () => {
    mocks.availableMcpTools.mockResolvedValue(new Set());

    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/api/mcp/skills'],
      ['GET', '/api/mcp/skills/1'],
      ['POST', '/api/mcp/skills', { slug: 'demo', title: 'Demo', code: 'return 1;' }],
      ['PATCH', '/api/mcp/skills/1', { title: 'Updated' }],
      ['DELETE', '/api/mcp/skills/1'],
      ['POST', '/api/mcp/skills/1/run', { dryRun: true }],
    ];

    for (const [method, path, body] of routes) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(403);
      const data = (await res.json()) as { code?: string };
      expect(data.code).toBe('mcp_access_denied');
    }
  });

  it('runCodeSkill не увеличивает run_count и не обновляет last_run_at при dryRun === true', async () => {
    mocks.runCodeInSandbox.mockResolvedValue({
      result: { ok: true },
      logs: [],
      toolCalls: [],
      durationMs: 5,
    });
    mocks.dbQuery.mockResolvedValue({ rowCount: 1, rows: [] });

    const viewer: Viewer = { userId: 7, role: 'owner', isStaff: true };
    const skill: CodeSkill = {
      id: 42,
      accountId: 1,
      slug: 'triage-bugs',
      title: 'Triage bugs',
      description: '',
      code: 'return { ok: true };',
      inputSchema: {},
      mode: 'read_only',
      requiredTools: [],
      createdBy: 7,
      createdByName: 'Dev',
      updatedBy: 7,
      updatedByName: 'Dev',
      runCount: 3,
      lastRunAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      canEdit: true,
    };

    const dry = await runCodeSkill(skill, {
      acc: 1,
      viewer,
      allowedTools: ['search_records'],
      callTool: async () => ({}),
      dryRun: true,
      db: { query: mocks.dbQuery } as never,
    });
    expect(dry.dryRun).toBe(true);
    expect(mocks.dbQuery).not.toHaveBeenCalled();

    const real = await runCodeSkill(skill, {
      acc: 1,
      viewer,
      allowedTools: ['search_records'],
      callTool: async () => ({}),
      dryRun: false,
      db: { query: mocks.dbQuery } as never,
    });
    expect(real.dryRun).toBe(false);
    expect(mocks.dbQuery).toHaveBeenCalledTimes(1);
    expect(String(mocks.dbQuery.mock.calls[0]?.[0])).toContain('run_count = run_count + 1');
  });
});
