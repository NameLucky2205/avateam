import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  resolveScope: vi.fn(),
  createRule: vi.fn(),
  updateRule: vi.fn(),
  getRule: vi.fn(),
  applyRule: vi.fn(),
  previewRule: vi.fn(),
  auditMailboxAccess: vi.fn(),
}));

vi.mock('./model.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./model.js')>()),
  resolveScope: mocks.resolveScope,
}));

vi.mock('./rules.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./rules.js')>()),
  createRule: mocks.createRule,
  updateRule: mocks.updateRule,
  getRule: mocks.getRule,
  applyRule: mocks.applyRule,
  previewRule: mocks.previewRule,
}));

vi.mock('./mailbox-audit.js', () => ({
  auditMailboxAccess: mocks.auditMailboxAccess,
}));

import { emailRouter } from './routes.js';
import { mailRuleTools } from '../mcp/mail-rule-tools.js';
import { InvalidToolArgs } from '../mcp/args.js';

describe('область применения почтового правила одного ящика — HTTP и MCP (#471)', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { userId: 7, accountId: 1, role: 'owner', login: 'admin', isStaff: true } as never;
    next();
  });
  app.use('/api', emailRouter);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'validation' });
      return;
    }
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
    vi.clearAllMocks();
    mocks.resolveScope.mockImplementation(async (_v, input) => {
      if (input === 42) return { kind: 'box', id: 42, email: 'box42@example.com' };
      if (input === 99) return { kind: 'box', id: 99, email: 'box99@example.com' };
      return { kind: 'all' };
    });
    mocks.applyRule.mockResolvedValue(3);
    mocks.previewRule.mockResolvedValue({ matched: 2, sample: [] });
  });

  it('POST /api/mail/rules без existingAccount ограничивает applyRule ящиком imapAccountId правила', async () => {
    const rule = {
      id: 10, matchType: 'from_domain', pattern: 'promo.example',
      category: null, folder: 'trash', imapAccountId: 42,
    };
    mocks.createRule.mockResolvedValue(rule);

    const res = await fetch(`${base}/api/mail/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        matchType: 'from_domain', pattern: 'promo.example', folder: 'trash',
        imapAccountId: 42, applyToExisting: true,
      }),
    });
    expect(res.status).toBe(201);
    expect(mocks.resolveScope).toHaveBeenCalledWith(expect.anything(), 42);
    expect(mocks.applyRule).toHaveBeenCalledWith(7, rule, {
      scope: { kind: 'box', id: 42, email: 'box42@example.com' },
      folder: undefined,
      overrideManual: false,
    });
  });

  it('POST /api/mail/rules отклоняет конфликтующий existingAccount для правила одного ящика', async () => {
    const res = await fetch(`${base}/api/mail/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        matchType: 'from_domain', pattern: 'promo.example', folder: 'trash',
        imapAccountId: 42, existingAccount: 99, applyToExisting: true,
      }),
    });
    expect(res.status).toBe(400);
    expect(mocks.createRule).not.toHaveBeenCalled();
    expect(mocks.applyRule).not.toHaveBeenCalled();
  });

  it('PATCH /api/mail/rules/:id без imapAccountId и existingAccount сохраняет и применяет scope существующего imapAccountId', async () => {
    const existing = {
      id: 10, matchType: 'from_domain', pattern: 'promo.example',
      category: null, folder: 'trash', imapAccountId: 42,
    };
    mocks.getRule.mockResolvedValue(existing);
    mocks.updateRule.mockResolvedValue(existing);

    const res = await fetch(`${base}/api/mail/rules/10`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        matchType: 'from_domain', pattern: 'promo.example', folder: 'trash',
        applyToExisting: true,
      }),
    });
    expect(res.status).toBe(200);
    expect(mocks.resolveScope).toHaveBeenCalledWith(expect.anything(), 42);
    expect(mocks.applyRule).toHaveBeenCalledWith(7, existing, {
      scope: { kind: 'box', id: 42, email: 'box42@example.com' },
      folder: undefined,
      overrideManual: false,
    });
  });

  it('PATCH /api/mail/rules/:id отклоняет чужой existingAccount для правила, привязанного к ящику', async () => {
    mocks.getRule.mockResolvedValue({
      id: 10, matchType: 'from_domain', pattern: 'promo.example',
      category: null, folder: 'trash', imapAccountId: 42,
    });

    const res = await fetch(`${base}/api/mail/rules/10`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        matchType: 'from_domain', pattern: 'promo.example', folder: 'trash',
        existingAccount: 99, applyToExisting: true,
      }),
    });
    expect(res.status).toBe(400);
    expect(mocks.updateRule).not.toHaveBeenCalled();
    expect(mocks.applyRule).not.toHaveBeenCalled();
  });

  it('MCP mail_apply_rule отклоняет попытку применить правило одного ящика к другому mailboxId', async () => {
    const applyTool = mailRuleTools.find((tool) => tool.name === 'mail_apply_rule')!;
    mocks.getRule.mockResolvedValue({
      id: 10, matchType: 'from_domain', pattern: 'promo.example',
      category: null, folder: 'trash', imapAccountId: 42,
    });
    const viewer = { userId: 7, role: 'owner' as const, isStaff: true };

    await expect(applyTool.handler({ id: 10, mailboxId: 99, dry_run: true }, viewer))
      .rejects.toThrow(InvalidToolArgs);
    expect(mocks.previewRule).not.toHaveBeenCalled();

    const ok = await applyTool.handler({ id: 10, dry_run: true }, viewer);
    expect(ok).toMatchObject({ dryRun: true, ruleId: 10, matched: 2 });
    expect(mocks.resolveScope).toHaveBeenCalledWith(expect.anything(), 42);
  });
});
