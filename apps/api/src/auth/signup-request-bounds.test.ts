import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

const mocks = vi.hoisted(() => ({
  createSignupRequest: vi.fn(),
}));

vi.mock('../signup-requests.js', () => ({
  createSignupRequest: mocks.createSignupRequest,
}));
vi.mock('../security/rate-limit.js', () => ({
  makeLimiter: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

import { authRouter } from './routes.js';

function postSignupRequest(body: unknown): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    const req = { method: 'POST', url: '/auth/signup-request', body, headers: {} } as Request;
    let status = 200;
    const res = {
      set: () => res,
      status: (value: number) => { status = value; return res; },
      json: (value: unknown) => { resolve({ status, body: value }); return res; },
    } as unknown as Response;
    const next: NextFunction = (err?: unknown) => {
      const failure = err as { status?: number; name?: string; message?: string } | undefined;
      resolve({ status: failure ? failure.status ?? (failure.name === 'ZodError' ? 400 : 500) : 404, body: failure?.message });
    };
    (authRouter as unknown as { handle(req: Request, res: Response, next: NextFunction): void }).handle(req, res, next);
  });
}

describe('POST /api/auth/signup-request: ограничения длины ввода (L2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createSignupRequest.mockResolvedValue(undefined);
  });

  const valid = {
    login: 'ivanov',
    password: 'valid-password-10',
    name: 'Иван',
    surname: 'Иванов',
    email: 'ivan@example.com',
    comment: 'Хочу доступ',
  };

  it('принимает валидную заявку в пределах лимитов', async () => {
    const res = await postSignupRequest(valid);
    expect(res).toEqual({ status: 201, body: { ok: true } });
    expect(mocks.createSignupRequest).toHaveBeenCalledWith(valid);
  });

  it.each([
    ['password > 256', { ...valid, password: 'p'.repeat(257) }],
    ['login > 120', { ...valid, login: 'l'.repeat(121) }],
    ['name > 120', { ...valid, name: 'n'.repeat(121) }],
    ['email > 254', { ...valid, email: `${'e'.repeat(250)}@a.ru` }],
    ['comment > 1000', { ...valid, comment: 'c'.repeat(1001) }],
  ])('отклоняет %s с 400 до вызова createSignupRequest / scrypt', async (_label, payload) => {
    const res = await postSignupRequest(payload);
    expect(res.status).toBe(400);
    expect(mocks.createSignupRequest).not.toHaveBeenCalled();
  });
});
