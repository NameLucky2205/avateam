import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';

const mocks = vi.hoisted(() => ({ visible: vi.fn(), touch: vi.fn(), leave: vi.fn(), viewers: vi.fn(), visits: vi.fn() }));
vi.mock('./records.js', () => ({ recordVisibleTo: mocks.visible }));
vi.mock('./record-presence.js', () => ({ touchRecordVisit: mocks.touch, leaveRecordVisit: mocks.leave,
  listRecordViewers: mocks.viewers, listRecordVisits: mocks.visits }));
vi.mock('express-rate-limit', () => ({ rateLimit: () => (_req: Request, _res: Response, next: NextFunction) => next() }));
import { recordPresenceRouter } from './record-presence-routes.js';

const visitId = '44bf05dd-bfa1-43ca-b643-97e810bd0ccd';
const auth = { sessionId: 3, accountId: 1, userId: 7, name: 'Наблюдатель', login: 'observer', role: 'member' as const, isStaff: true };
let authenticated = true;
let staff = true;
const base = '/records/42';
// Запускаем настоящий Express-router без TCP-порта и базы: важны гейты и контракт.
function request(url: string, method = 'GET', body?: unknown): Promise<{ status: number; headers: Map<string, string>; body: unknown }> {
  return new Promise(resolve => {
    const parsed = new URL(url, 'http://test');
    const req = { method, url, headers: {}, query: Object.fromEntries(parsed.searchParams), body,
      ...(authenticated ? { auth: { ...auth, isStaff: staff } } : {}) } as Request;
    const headers = new Map<string, string>();
    let status = 200;
    const res = {
      set: (name: string, value: string) => { headers.set(name.toLowerCase(), value); return res; },
      status: (code: number) => { status = code; return res; },
      json: (value: unknown) => { resolve({ status, headers, body: value }); return res; },
    } as unknown as Response;
    const next: NextFunction = (err?: unknown) => {
      const failure = err as { status?: number; name?: string; message?: string } | undefined;
      resolve({ status: failure ? failure.status ?? (failure.name === 'ZodError' ? 400 : 500) : 404, headers, body: failure?.message });
    };
    (recordPresenceRouter as unknown as { handle(req: Request, res: Response, next: NextFunction): void }).handle(req, res, next);
  });
}
beforeEach(() => {
  vi.clearAllMocks(); authenticated = true; staff = true;
  mocks.visible.mockResolvedValue(true);
  mocks.touch.mockResolvedValue({ viewers: [], serverTime: '2026-11-20T01:00:00.000Z' });
  mocks.leave.mockResolvedValue(undefined);
  mocks.viewers.mockResolvedValue({ viewers: [], serverTime: '2026-11-20T01:00:00.000Z' });
  mocks.visits.mockResolvedValue({ items: [], nextCursor: null });
});
const post = (path: string, body: unknown = { visitId }) => request(`${base}${path}`, 'POST', body);

describe('присутствие доступно сотруднику с правом чтения', () => {
  it('наблюдатель отмечает себя без права редактирования и получает некэшируемый ответ', async () => {
    const res = await post('/presence');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(mocks.visible).toHaveBeenCalledWith(42, { userId: 7, role: 'member', isStaff: true });
    expect(mocks.touch).toHaveBeenCalledWith(42, visitId, auth);
  });
  it('не выдаёт присутствие и историю анониму или внешнему клиенту', async () => {
    authenticated = false;
    expect((await request(`${base}/presence`)).status).toBe(401);
    authenticated = true; staff = false;
    expect((await request(`${base}/presence`)).status).toBe(403);
    expect((await request(`${base}/visits`)).status).toBe(403);
    expect((await post('/presence')).status).toBe(403);
    expect((await post('/presence/leave')).status).toBe(403);
    expect(mocks.visible).not.toHaveBeenCalled();
    expect(mocks.touch).not.toHaveBeenCalled();
  });
  it('для скрытой или удалённой записи не читает историю и не пишет посещение, а leave идемпотентен (C3A-2)', async () => {
    mocks.visible.mockResolvedValue(false);
    for (const run of [() => request(`${base}/presence`), () => request(`${base}/visits`), () => post('/presence')]) {
      expect((await run()).status).toBe(404);
    }
    const left = await post('/presence/leave');
    expect(left.status).toBe(200);
    expect(left.headers.get('cache-control')).toBe('no-store');
    expect(left.body).toEqual({ ok: true });
    expect(mocks.viewers).not.toHaveBeenCalled();
    expect(mocks.visits).not.toHaveBeenCalled();
    expect(mocks.touch).not.toHaveBeenCalled();
    expect(mocks.leave).not.toHaveBeenCalled();
  });
  it('закрывает только указанное посещение текущей сессии и передаёт курсор истории', async () => {
    expect((await post('/presence/leave')).status).toBe(200);
    expect(mocks.leave).toHaveBeenCalledWith(42, visitId, auth);
    expect((await request(`${base}/visits?limit=5&before=MTI`)).status).toBe(200);
    expect(mocks.visits).toHaveBeenCalledWith(42, { limit: 5, before: 'MTI' });
  });
  it('отклоняет подмену сотрудника, неправильный номер и слишком большую страницу', async () => {
    expect((await post('/presence', { visitId, userId: 1 })).status).toBe(400);
    expect((await request(`${base.replace('/42', '/-1')}/presence`)).status).toBe(400);
    expect((await request(`${base}/visits?limit=10000`)).status).toBe(400);
    expect(mocks.touch).not.toHaveBeenCalled();
  });
});
