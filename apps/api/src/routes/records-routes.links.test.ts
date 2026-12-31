// Route-level unit test (без PostgreSQL) для POST /records/:id/links и DELETE /links/:id (#513, #749).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

const mocks = vi.hoisted(() => ({
  addLink: vi.fn(),
  deleteLink: vi.fn(),
  listLinks: vi.fn(),
  ganttLinks: vi.fn(),
}));

vi.mock('../links.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../links.js')>();
  return {
    ...actual,
    addLink: mocks.addLink,
    deleteLink: mocks.deleteLink,
    listLinks: mocks.listLinks,
    ganttLinks: mocks.ganttLinks,
  };
});

const { recordsRouter } = await import('./records-routes.js');

function findRouteHandler(method: 'post' | 'delete', path: string) {
  const stack = (recordsRouter as unknown as {
    stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => void }> } }>;
  }).stack;
  const layer = stack.find((l) => l.route?.path === path && l.route.methods[method]);
  if (!layer?.route) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
  return layer.route.stack[layer.route.stack.length - 1]!.handle;
}

function invokeRoute(
  handler: (req: Request, res: Response, next: NextFunction) => void,
  req: Partial<Request>,
): Promise<{ status: number; body: unknown; error: unknown }> {
  return new Promise((resolve) => {
    let status = 200;
    const res = {
      status(code: number) { status = code; return this; },
      json(body: unknown) { resolve({ status, body, error: null }); return this; },
    } as unknown as Response;
    const next: NextFunction = (err?: unknown) => {
      resolve({ status, body: null, error: err ?? null });
    };
    handler(req as Request, res, next);
  });
}

const auth = {
  sessionId: 1,
  userId: 12,
  accountId: 1,
  login: 'member',
  name: 'Member',
  role: 'member' as const,
  isStaff: true,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('recordsRouter link routes (#513, #749)', () => {
  it('DELETE /links/:id передаёт ?recordId в deleteLink для возврата связей текущей карточки (#749)', async () => {
    const handler = findRouteHandler('delete', '/links/:id');
    const linksB = [{ id: 8, fromId: 20, toId: 40, kind: 'rel', otherId: 40, dir: 'out' }];
    mocks.deleteLink.mockResolvedValueOnce(linksB);

    const out = await invokeRoute(handler, {
      params: { id: '5' },
      query: { recordId: '20' },
      auth,
    } as Partial<Request>);

    expect(out.error).toBeNull();
    expect(out.status).toBe(200);
    expect(out.body).toEqual(linksB);
    expect(mocks.deleteLink).toHaveBeenCalledWith(5, { userId: 12, role: 'member', isStaff: true }, 20);
  });

  it('DELETE /links/:id без ?recordId вызывает deleteLink с undefined (#749)', async () => {
    const handler = findRouteHandler('delete', '/links/:id');
    mocks.deleteLink.mockResolvedValueOnce([]);

    const out = await invokeRoute(handler, {
      params: { id: '5' },
      query: {},
      auth,
    } as Partial<Request>);

    expect(out.error).toBeNull();
    expect(mocks.deleteLink).toHaveBeenCalledWith(5, { userId: 12, role: 'member', isStaff: true }, undefined);
  });

  it('DELETE /links/:id отклоняет невалидный ?recordId ошибкой валидации', async () => {
    const handler = findRouteHandler('delete', '/links/:id');
    const out = await invokeRoute(handler, {
      params: { id: '5' },
      query: { recordId: 'not-a-number' },
      auth,
    } as Partial<Request>);

    expect(out.error).toBeTruthy();
    expect(mocks.deleteLink).not.toHaveBeenCalled();
  });

  it('POST /records/:id/links пробрасывает 403 от addLink при нехватке прав (#513)', async () => {
    const handler = findRouteHandler('post', '/records/:id/links');
    mocks.addLink.mockRejectedValueOnce(Object.assign(new Error('Нет прав'), { status: 403 }));

    const out = await invokeRoute(handler, {
      params: { id: '10' },
      body: { toId: 20, kind: 'blocks' },
      auth,
    } as Partial<Request>);

    expect(out.error).toMatchObject({ status: 403 });
    expect(mocks.addLink).toHaveBeenCalledWith(10, 20, 'blocks', { userId: 12, role: 'member', isStaff: true });
  });
});
