// Юнит-тесты ручного повтора событий Git (GitLab #646):
// resetEvent не снимает активную блокировку locked_until > now(), а маршрут
// POST /git/events/:id/retry возвращает 409 при занятом или перехваченном событии.
import type { Server } from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  bypassQuery: vi.fn(),
  accountId: vi.fn(async () => 1),
  handleGitEvent: vi.fn(async () => ({ touched: [] })),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  bypassQuery: mocks.bypassQuery,
  runWithAccount: async <T>(_acc: number, fn: () => Promise<T>) => fn(),
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../auth/middleware.js', () => ({
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('./dispatch.js', () => ({ handleGitEvent: mocks.handleGitEvent }));
vi.mock('./webhook.js', () => ({
  gitlabWebhookHandler: () => async (_req: Request, res: Response) => { res.json({ ok: true }); },
}));
vi.mock('./repos.js', () => ({
  listRepos: vi.fn(async () => []),
  updateRepo: vi.fn(async () => ({})),
}));

const { resetEvent } = await import('./events.js');
const { gitAdminRouter } = await import('./routes.js');

const app = express();
app.use(express.json());
app.use('/api', gitAdminRouter);

let server: Server;
let base = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => { server.close(() => resolve()); });
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('resetEvent (#646)', () => {
  it('атомарно проверяет (locked_until IS NULL OR locked_until <= now()) и applied_at IS NULL', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] });

    await expect(resetEvent(42)).resolves.toBe(true);
    expect(mocks.poolQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mocks.poolQuery.mock.calls[0]!;
    expect(sql).toContain('applied_at IS NULL');
    expect(sql).toContain('(locked_until IS NULL OR locked_until <= now())');
    expect(params).toEqual([42, 1]);
  });

  it('возвращает false, если событие сейчас захвачено (locked_until > now()) или уже применено', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    await expect(resetEvent(42)).resolves.toBe(false);
  });
});

describe('POST /api/git/events/:id/retry (#646)', () => {
  it('возвращает 409 и не запускает обработчик, когда событие активно обрабатывается (locked_until > now())', async () => {
    // resetEvent не обновил ни одной строки из-за активного locked_until.
    mocks.poolQuery.mockResolvedValueOnce({ rowCount: 0, rows: [] });

    const res = await fetch(`${base}/api/git/events/77/retry`, { method: 'POST' });
    expect(res.status).toBe(409);
    const body = await res.json() as { error: string };
    expect(body.error).toContain('обрабатывается');
    expect(mocks.handleGitEvent).not.toHaveBeenCalled();
  });

  it('возвращает 409, если событие перехвачено между resetEvent и claim (processEvent -> skipped)', async () => {
    mocks.poolQuery
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // resetEvent
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }); // claim -> null => skipped

    const res = await fetch(`${base}/api/git/events/78/retry`, { method: 'POST' });
    expect(res.status).toBe(409);
    expect(mocks.handleGitEvent).not.toHaveBeenCalled();
  });

  it('успешно сбрасывает и обрабатывает свободное упавшее событие', async () => {
    mocks.poolQuery
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // resetEvent
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: '79', repo_id: '7', event_kind: 'push', payload: { object_kind: 'push' } }],
      }) // claim
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // mark applied

    const res = await fetch(`${base}/api/git/events/79/retry`, { method: 'POST' });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ result: 'applied' });
    expect(mocks.handleGitEvent).toHaveBeenCalledTimes(1);
    expect(mocks.handleGitEvent).toHaveBeenCalledWith({
      id: 79,
      repoId: 7,
      eventKind: 'push',
      payload: { object_kind: 'push' },
    });
  });
});
