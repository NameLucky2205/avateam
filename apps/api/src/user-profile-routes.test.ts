import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import type { SessionUser } from './auth/sessions.js';
import { currentAccountId } from './db.js';

const mocks = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock('./user-profile.js', async original => ({ ...await original<object>(), getOwnProfile: mocks.get, patchOwnProfile: mocks.patch }));
vi.mock('./security/rate-limit.js', () => ({ makeLimiter: () => (_req: Request, _res: Response, next: NextFunction) => next() }));
import { authRouter } from './auth/routes.js';

const auth: SessionUser = { sessionId: 1, accountId: 3, userId: 7, login: 'member', name: 'Иван Соколов', role: 'member', isStaff: true };
const profile = { id: 7, login: 'member', name: 'Иван', surname: 'Соколов', email: null, description: '',
  phone: '', jobTitle: '', department: '', avatarDisplaySize: 'normal', avatarUrl: null, avatarVersion: 0, locale: null };
let accountAtCall: number | null;
function request(method: string, body?: unknown, session: SessionUser | null = auth): Promise<{ status: number; headers: Map<string, string>; body: unknown }> {
  return new Promise(resolve => {
    const req = { method, url: '/auth/profile', body, headers: {}, ...(session ? { auth: session } : {}) } as Request;
    let status = 200; const headers = new Map<string, string>();
    const res = { set: (key: string, value: string) => { headers.set(key.toLowerCase(), value); return res; },
      status: (value: number) => { status = value; return res; },
      json: (value: unknown) => { resolve({ status, headers, body: value }); return res; } } as unknown as Response;
    const next: NextFunction = (err?: unknown) => {
      const failure = err as { status?: number; name?: string; message?: string } | undefined;
      resolve({ status: failure ? failure.status ?? (failure.name === 'ZodError' ? 400 : 500) : 404, headers, body: failure?.message });
    };
    (authRouter as unknown as { handle(req: Request, res: Response, next: NextFunction): void }).handle(req, res, next);
  });
}
beforeEach(() => {
  vi.clearAllMocks(); accountAtCall = null;
  mocks.get.mockImplementation(async () => { accountAtCall = currentAccountId(); return profile; });
  mocks.patch.mockImplementation(async () => { accountAtCall = currentAccountId(); return profile; });
});

describe('собственный профиль не требует административного раздела', () => {
  it('GET и PATCH явно устанавливают tenant-контекст из сессии ещё до общего middleware', async () => {
    const get = await request('GET');
    expect(get).toMatchObject({ status: 200, body: profile }); expect(get.headers.get('cache-control')).toBe('no-store');
    expect(accountAtCall).toBe(3); expect(mocks.get).toHaveBeenCalledWith(auth);
    expect((await request('PATCH', { name: ' Имя ', email: ' ', currentPassword: 'secret' })).status).toBe(200);
    expect(accountAtCall).toBe(3);
    expect(mocks.patch).toHaveBeenCalledWith(auth, { name: 'Имя', email: null, currentPassword: 'secret' }, undefined, undefined, { ip: '', userAgent: null });
  });
  it('внешний клиент может изменить свои контакты и личный размер', async () => {
    const client = { ...auth, isStaff: false };
    expect((await request('PATCH', { phone: '+7', jobTitle: 'Врач', department: 'ИТ', avatarDisplaySize: 'large' }, client)).status).toBe(200);
    expect(mocks.patch).toHaveBeenCalledWith(client, { phone: '+7', jobTitle: 'Врач', department: 'ИТ', avatarDisplaySize: 'large' }, undefined, undefined, { ip: '', userAgent: null });
  });
  it('ошибка 403 при смене e-mail без верного пароля пробрасывается клиенту', async () => {
    mocks.patch.mockRejectedValueOnce(Object.assign(new Error('Для смены e-mail введите текущий пароль'), { status: 403 }));
    const res = await request('PATCH', { email: 'new@example.test' });
    expect(res).toMatchObject({ status: 403, body: 'Для смены e-mail введите текущий пароль' });
  });
  it('аноним не получает и не меняет профиль', async () => {
    expect((await request('GET', undefined, null)).status).toBe(401);
    expect((await request('PATCH', { name: 'Имя' }, null)).status).toBe(401);
    expect(mocks.get).not.toHaveBeenCalled(); expect(mocks.patch).not.toHaveBeenCalled();
  });
  it('не пропускает подмену идентификатора, роль, логин или пароль в личном патче', async () => {
    for (const field of ['id', 'userId', 'accountId', 'role', 'kind', 'status', 'login', 'password', 'sections']) {
      expect((await request('PATCH', { name: 'Имя', [field]: 'owner' })).status).toBe(400);
    }
    expect(mocks.patch).not.toHaveBeenCalled();
  });
});
