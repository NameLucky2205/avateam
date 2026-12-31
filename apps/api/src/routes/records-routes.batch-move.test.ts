// Route-level DB-free unit tests for POST /records/batch (#604) and POST /records/:id/move (#474).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

const mocks = vi.hoisted(() => ({
  can: vi.fn(async () => true),
  recordObjectTypeKey: vi.fn(async () => 'task'),
  recordVisibleTo: vi.fn(async () => true),
  assertMayChangeTask: vi.fn(async () => undefined),
  assertMayHandleTicket: vi.fn(async () => undefined),
  setStatusClosingChildren: vi.fn(async () => undefined),
  moveRecord: vi.fn(async () => ({ id: 10 })),
  getRecord: vi.fn(async (id: number) => ({ id })),
}));

vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('./shared.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./shared.js')>();
  return { ...actual, recordObjectTypeKey: mocks.recordObjectTypeKey };
});
vi.mock('../records.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../records.js')>();
  return {
    ...actual,
    recordVisibleTo: mocks.recordVisibleTo,
    assertMayChangeTask: mocks.assertMayChangeTask,
    moveRecord: mocks.moveRecord,
    getRecord: mocks.getRecord,
  };
});
vi.mock('../helpdesk/rights.js', () => ({ assertMayHandleTicket: mocks.assertMayHandleTicket }));
vi.mock('../records-open-children.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../records-open-children.js')>();
  return { ...actual, setStatusClosingChildren: mocks.setStatusClosingChildren };
});

const { recordsRouter } = await import('./records-routes.js');

function findRouteHandler(method: 'post', path: string) {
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
  mocks.can.mockResolvedValue(true);
  mocks.recordObjectTypeKey.mockResolvedValue('task');
  mocks.recordVisibleTo.mockResolvedValue(true);
  mocks.assertMayChangeTask.mockResolvedValue(undefined);
  mocks.assertMayHandleTicket.mockResolvedValue(undefined);
  mocks.setStatusClosingChildren.mockResolvedValue(undefined);
});

describe('POST /records/batch (#604) и POST /records/:id/move (#474)', () => {
  it('POST /records/batch без closeChildren вызывает setStatusClosingChildren в одной транзакции и возвращает ошибку при отказе родителя (#604)', async () => {
    const handler = findRouteHandler('post', '/records/batch');
    mocks.setStatusClosingChildren.mockRejectedValueOnce(
      Object.assign(new Error('Переход в этот статус недоступен по процессу'), { status: 400 }),
    );

    const out = await invokeRoute(handler, {
      body: { status: [{ id: 10, statusKey: 'done', comment: 'Готово' }] },
      auth,
    } as Partial<Request>);

    expect(out.error).toBeNull();
    expect(out.status).toBe(200);
    expect(mocks.setStatusClosingChildren).toHaveBeenCalledWith(
      10,
      'done',
      { userId: 12, role: 'member', isStaff: true },
      {
        closeChildren: false,
        silent: false,
        comment: 'Готово',
        cascadeFrom: undefined,
        returnReason: undefined,
        returnNote: undefined,
      },
    );
    expect(out.body).toEqual({
      total: 1,
      ok: 0,
      failed: 1,
      results: [{ op: 'status', ok: false, id: 10, error: 'Переход в этот статус недоступен по процессу' }],
    });
  });

  it('POST /records/:id/move пробрасывает statusKey и 400 «Неизвестный статус» (#474)', async () => {
    const handler = findRouteHandler('post', '/records/:id/move');
    mocks.moveRecord.mockRejectedValueOnce(Object.assign(new Error('Неизвестный статус'), { status: 400 }));

    const out = await invokeRoute(handler, {
      params: { id: '10' },
      body: { targetTypeKey: 'deal', statusKey: 'bogus_status' },
      auth,
    } as Partial<Request>);

    expect(out.error).toMatchObject({ status: 400, message: 'Неизвестный статус' });
    expect(mocks.moveRecord).toHaveBeenCalledWith(10, 'deal', 12, { statusKey: 'bogus_status' });
  });
});
