import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import type { SessionUser } from './auth/sessions.js';
import type { Db } from './db.js';

const mocks = vi.hoisted(() => ({ access: vi.fn(), normalize: vi.fn(), save: vi.fn(), remove: vi.fn(), get: vi.fn() }));
vi.mock('./user-avatar.js', () => ({ assertAvatarAccess: mocks.access, normalizeAvatar: mocks.normalize,
  saveUserAvatar: mocks.save, removeUserAvatar: mocks.remove, getUserAvatar: mocks.get, AVATAR_UPLOAD_MAX_BYTES: 5 * 1024 * 1024 }));
vi.mock('express-rate-limit', () => ({ rateLimit: () => (_req: Request, _res: Response, next: NextFunction) => next() }));
const permissionRole = vi.hoisted(() => vi.fn(() => false));
vi.mock('./permission-context.js', async original => ({ ...await original<object>(), hasPermissionRole: permissionRole }));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1 }));
import { userAvatarRouter } from './user-avatar-routes.js';

const auth: SessionUser = { sessionId: 3, accountId: 1, userId: 7, name: 'Посетитель', login: 'visitor', role: 'member', isStaff: true };
let requestAuth = auth;
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x11]);
const metadata = { userId: 7, avatarUrl: `/api/users/7/avatar?v=${'a'.repeat(64)}`, avatarVersion: 1 };
interface Result { status: number; headers: Map<string, string>; body: unknown }

/** Реальный router и raw body-parser, без TCP-порта и живой базы. */
function request(method: string, body?: Buffer, authenticated = true, path = '/users/7/avatar'): Promise<Result> {
  return new Promise(resolve => {
    const stream = new PassThrough();
    const req = Object.assign(stream, { method, url: path, complete: false,
      query: Object.fromEntries(new URL(path, 'http://test').searchParams),
      headers: body ? { 'content-type': 'image/png', 'content-length': String(body.length) } : {},
      ...(authenticated ? { auth: requestAuth } : {}) }) as unknown as Request;
    const headers = new Map<string, string>();
    let status = 200;
    const res = {
      set: (key: string | Record<string, string>, value?: string) => {
        if (typeof key === 'string') headers.set(key.toLowerCase(), value ?? '');
        else for (const [name, val] of Object.entries(key)) headers.set(name.toLowerCase(), val);
        return res;
      },
      status: (value: number) => { status = value; return res; },
      json: (value: unknown) => { resolve({ status, headers, body: value }); return res; },
      send: (value: unknown) => { resolve({ status, headers, body: value }); return res; },
    } as unknown as Response;
    const next: NextFunction = (err?: unknown) => {
      const failure = err as { status?: number; name?: string; message?: string } | undefined;
      resolve({ status: failure ? failure.status ?? (failure.name === 'ZodError' ? 400 : 500) : 404,
        headers, body: failure?.message });
    };
    (userAvatarRouter as unknown as { handle(req: Request, res: Response, next: NextFunction): void }).handle(req, res, next);
    stream.end(body);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  permissionRole.mockReturnValue(false);
  requestAuth = auth;
  mocks.access.mockResolvedValue(undefined);
  mocks.normalize.mockResolvedValue(jpeg);
  mocks.save.mockResolvedValue(metadata);
  mocks.remove.mockResolvedValue({ userId: 7, avatarUrl: null, avatarVersion: 2 });
  mocks.get.mockResolvedValue(jpeg);
});

describe('маршруты фото защищают вход до чтения и обработки файла', () => {
  it('PUT проверяет права до декодера и сохраняет только нормализованные байты', async () => {
    const input = Buffer.from('original-image');
    const result = await request('PUT', input);
    expect(result).toMatchObject({ status: 200, body: metadata });
    expect(mocks.access).toHaveBeenCalledWith({ userId: 7, role: 'member', isStaff: true }, 7, 'write');
    expect(mocks.normalize).toHaveBeenCalledWith(input, undefined);
    expect(mocks.save).toHaveBeenCalledWith({ userId: 7, role: 'member', isStaff: true }, 7, jpeg);
    expect(mocks.access.mock.invocationCallOrder[0]).toBeLessThan(mocks.normalize.mock.invocationCallOrder[0]!);
    expect(result.headers.get('cache-control')).toBe('no-store');
  });
  it('не пускает анонима и не обрабатывает файл сотрудника без права правки', async () => {
    expect((await request('PUT', jpeg, false)).status).toBe(401);
    mocks.access.mockRejectedValue(Object.assign(new Error('Нет доступа'), { status: 403 }));
    expect((await request('PUT', jpeg)).status).toBe(403);
    expect(mocks.normalize).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('ограниченный администратор меняет своё фото, а чужое запрещено до декодирования', async () => {
    const { assertAvatarAccess } = await vi.importActual<typeof import('./user-avatar.js')>('./user-avatar.js');
    const db = { query: vi.fn().mockResolvedValue({ rows: [{ id: 8, role: 'member' }] }) } as unknown as Db;
    permissionRole.mockReturnValue(true);
    requestAuth = { ...auth, role: 'admin' };
    mocks.access.mockImplementation((viewer, id, mode) => assertAvatarAccess(viewer, id, mode, db));
    expect((await request('PUT', jpeg, true, '/users/8/avatar')).status).toBe(403);
    expect(mocks.normalize).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    expect((await request('PUT', jpeg)).status).toBe(200);
    expect(mocks.normalize).toHaveBeenCalledOnce();
  });
  it('не читает тело больше5МБ даже с допустимым форматом и номером', async () => {
    const result = await request('PUT', Buffer.alloc(5 * 1024 * 1024 + 1));
    expect(result.status).toBe(413);
    expect(result.body).toBe('Фото должно быть не больше 5 МБ');
    expect(mocks.normalize).not.toHaveBeenCalled();
  });
  it('GET отдаёт известный JPEG с запретом sniff и общих кэшей, DELETE — только метаданные', async () => {
    const result = await request('GET');
    expect(result.status).toBe(200);
    expect(result.body).toEqual(jpeg);
    expect(result.headers.get('content-type')).toBe('image/jpeg');
    expect(result.headers.get('x-content-type-options')).toBe('nosniff');
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(await request('DELETE')).toMatchObject({ status: 200, body: { userId: 7, avatarUrl: null, avatarVersion: 2 } });
    expect((await request('GET', undefined, false)).status).toBe(401);
    expect((await request('DELETE', undefined, false)).status).toBe(401);
  });
  it('не принимает неверный номер пользователя', async () => {
    expect((await request('PUT', jpeg, true, '/users/-1/avatar')).status).toBe(400);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.normalize).not.toHaveBeenCalled();
  });
  it('передаёт полную геометрию кадра и отклоняет частичные, бесконечные и лишние параметры до декодирования', async () => {
    expect((await request('PUT', jpeg, true, '/users/7/avatar?centerX=0.25&centerY=0.75&zoom=2')).status).toBe(200);
    expect(mocks.normalize).toHaveBeenCalledWith(jpeg, { centerX: 0.25, centerY: 0.75, zoom: 2 });
    mocks.normalize.mockClear(); mocks.access.mockClear();
    for (const query of ['centerX=0.5', 'centerX=2&centerY=0.5&zoom=1', 'centerX=0.5&centerY=-1&zoom=1',
      'centerX=0.5&centerY=0.5&zoom=0.9', 'centerX=0.5&centerY=0.5&zoom=5', 'centerX=NaN&centerY=0.5&zoom=1',
      'centerX=0.5&centerY=0.5&zoom=Infinity', 'centerX=&centerY=0.5&zoom=1', 'centerX=0.5&centerY=0.5&zoom=1&id=8']) {
      expect((await request('PUT', jpeg, true, `/users/7/avatar?${query}`)).status).toBe(400);
    }
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.normalize).not.toHaveBeenCalled();
  });
  it('передаёт канонический хеш в чтение, отдаёт404 для устаревшего URL и отклоняет неверный хеш', async () => {
    const hash = 'a'.repeat(64);
    expect((await request('GET', undefined, true, `/users/7/avatar?v=${hash}`)).status).toBe(200);
    expect(mocks.get).toHaveBeenCalledWith({ userId: 7, role: 'member', isStaff: true }, 7, undefined, hash);
    mocks.get.mockRejectedValue(Object.assign(new Error('Фото изменено'), { status: 404 }));
    expect((await request('GET', undefined, true, `/users/7/avatar?v=${'b'.repeat(64)}`)).status).toBe(404);
    mocks.get.mockClear();
    expect((await request('GET', undefined, true, '/users/7/avatar?v=bad')).status).toBe(400);
    expect(mocks.get).not.toHaveBeenCalled();
  });
});
