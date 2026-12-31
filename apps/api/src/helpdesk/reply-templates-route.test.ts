// Чистые unit-тесты GitLab #569 (без PG): PUT /helpdesk/reply-templates
// отклоняет частично заполненные шаблоны и не затирает сохранённый список.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  saveReplyTemplates: vi.fn(),
  getReplyTemplates: vi.fn(),
}));

vi.mock('./settings.js', () => ({
  getDistribution: vi.fn(async () => ({ mode: 'queue', updatedAt: null, updatedBy: null })),
  saveDistribution: vi.fn(),
  getReplyTemplates: mocks.getReplyTemplates,
  saveReplyTemplates: mocks.saveReplyTemplates,
}));
vi.mock('../metamodel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../metamodel.js')>()),
  accountId: async () => 1,
}));
vi.mock('../permission-context.js', () => ({
  hasPermissionRole: () => false,
  runWithActorPermissions: async <T>(_userId: number, fn: () => Promise<T> | T) => fn(),
}));

import { runWithAccount } from '../db.js';
import { helpdeskRouter } from './routes.js';

function putTemplates(body: unknown, role: 'owner' | 'admin' | 'member' = 'admin'): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    let status = 200;
    const req = {
      method: 'PUT',
      url: '/helpdesk/reply-templates',
      originalUrl: '/api/helpdesk/reply-templates',
      query: {},
      headers: {},
      body,
      auth: { accountId: 1, userId: 5, role, isStaff: true },
    } as unknown as Request;
    const res = {
      status(code: number) { status = code; return this; },
      json(payload: unknown) { resolve({ status, body: payload }); return this; },
    } as unknown as Response;
    runWithAccount(1, () =>
      (helpdeskRouter as unknown as { handle(rq: Request, rs: Response, next: NextFunction): void }).handle(
        req,
        res,
        ((error?: unknown) => {
          if (error instanceof ZodError) {
            resolve({ status: 400, body: { error: error.issues.map((i) => i.message).join('; '), issues: error.issues } });
            return;
          }
          resolve({ status: error ? Number((error as { status?: number }).status ?? 500) : 404, body: error });
        }) as NextFunction,
      ),
    );
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PUT /helpdesk/reply-templates (GitLab #569)', () => {
  it('отклоняет шаблон без названия и не вызывает saveReplyTemplates', async () => {
    const res = await putTemplates([{ id: 't1', title: '   ', text: 'Здравствуйте!' }]);
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toContain('У шаблона нужно название');
    expect(mocks.saveReplyTemplates).not.toHaveBeenCalled();
  });

  it('отклоняет шаблон без текста и не вызывает saveReplyTemplates', async () => {
    const res = await putTemplates([{ id: 't1', title: 'Приветствие', text: '   ' }]);
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toContain('Шаблон пустой');
    expect(mocks.saveReplyTemplates).not.toHaveBeenCalled();
  });

  it('отклоняет смешанный список (валидный + частично заполненный), не перезаписывая сохранённые шаблоны', async () => {
    const res = await putTemplates([
      { id: 't1', title: 'Приняли', text: 'Обращение принято в работу.' },
      { id: 't2', title: '', text: 'Незавершённый черновик' },
    ]);
    expect(res.status).toBe(400);
    expect(mocks.saveReplyTemplates).not.toHaveBeenCalled();
  });

  it('сохраняет валидные шаблоны и возвращает результат', async () => {
    const saved = [{ id: 't1', title: 'Приняли', text: 'Обращение принято в работу.' }];
    mocks.saveReplyTemplates.mockResolvedValueOnce(saved);
    const res = await putTemplates(saved);
    expect(res).toEqual({ status: 200, body: saved });
    expect(mocks.saveReplyTemplates).toHaveBeenCalledWith(1, saved);
  });

  it('запрещает сохранение шаблонов обычному сотруднику (403)', async () => {
    const res = await putTemplates([], 'member');
    expect(res.status).toBe(403);
    expect(mocks.saveReplyTemplates).not.toHaveBeenCalled();
  });
});
