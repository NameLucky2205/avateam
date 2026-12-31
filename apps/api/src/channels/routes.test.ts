import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  ingestInbound: vi.fn(async () => ({ contactId: 1, recordId: 2, actionId: 3, created: true })),
}));

vi.mock('../db.js', () => ({
  pool: { query: vi.fn() },
  bypassQuery: vi.fn(),
  tx: vi.fn(),
  runWithAccount: async (_acc: number, fn: () => unknown) => fn(),
}));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: async (_uid: number, fn: () => unknown) => fn(),
  hasPermissionRole: () => false,
}));
vi.mock('./inbound.js', async (original) => ({
  ...(await original<typeof import('./inbound.js')>()),
  ingestInbound: mocks.ingestInbound,
}));

const { channelsRouter } = await import('./routes.js');

function postInbound(channel: string, body: unknown): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    let status = 200;
    const req = {
      method: 'POST',
      url: `/inbound/${channel}`,
      originalUrl: `/api/inbound/${channel}`,
      headers: {},
      body,
      auth: { sessionId: 1, accountId: 1, userId: 1, login: 'admin', name: 'Admin', role: 'admin', isStaff: true },
    } as unknown as Request;
    const res = {
      status(code: number) { status = code; return this; },
      json(payload: unknown) { resolve({ status, body: payload }); return this; },
    } as unknown as Response;
    (channelsRouter as unknown as { handle(r: Request, s: Response, n: NextFunction): void }).handle(req, res, ((err?: unknown) => {
      if (err instanceof ZodError) {
        resolve({ status: 400, body: { error: err.message } });
      } else if (err) {
        const e = err as Error & { status?: number };
        resolve({ status: e.status ?? 500, body: { error: e.message } });
      } else {
        resolve({ status: 404, body: {} });
      }
    }) as NextFunction);
  });
}

describe('POST /inbound/:channel validation (#731)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects from.phone longer than 100 characters before calling ingestInbound', async () => {
    const res = await postInbound('phone', {
      externalId: 'ext-1',
      from: { phone: '1'.repeat(101) },
      text: 'Тест',
    });
    expect(res.status).toBe(400);
    expect(mocks.ingestInbound).not.toHaveBeenCalled();
  });

  it('accepts from.phone up to 100 characters', async () => {
    const res = await postInbound('phone', {
      externalId: 'ext-2',
      from: { phone: '1'.repeat(100) },
      text: 'Тест',
    });
    expect(res.status).toBe(201);
    expect(mocks.ingestInbound).toHaveBeenCalledOnce();
  });
});
