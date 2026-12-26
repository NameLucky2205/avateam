// Маршрут «Спам» (helpdesk/routes.ts): внешней учётке и кривому номеру —
// отказ до любого обращения к базе.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { pool, runWithAccount } from '../db.js';
import { helpdeskRouter } from './routes.js';

afterEach(() => vi.restoreAllMocks());

function post(path: string, staff: boolean): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    let status = 200;
    const req = {
      method: 'POST', url: path, originalUrl: `/api${path}`, query: {}, headers: {}, body: {},
      auth: { accountId: 1, userId: 5, role: 'member', isStaff: staff },
    } as unknown as Request;
    const res = {
      status(code: number) { status = code; return this; },
      json(body: unknown) { resolve({ status, body }); return this; },
    } as unknown as Response;
    runWithAccount(1, () => (helpdeskRouter as unknown as { handle(rq: Request, rs: Response, next: NextFunction): void })
      .handle(req, res, ((error?: unknown) => {
        resolve({ status: error ? Number((error as { status?: number }).status ?? 500) : 404, body: error });
      }) as NextFunction));
  });
}

describe('POST /records/:id/spam', () => {
  it('внешняя учётка — 403, база не тронута', async () => {
    const query = vi.spyOn(pool, 'query');
    const result = await post('/records/61498/spam', false);
    expect(result).toEqual({ status: 403, body: { error: 'Отмечать спам могут только сотрудники' } });
    expect(query).not.toHaveBeenCalled();
  });

  it('некорректный номер — 400', async () => {
    const result = await post('/records/abc/spam', true);
    expect(result.status).toBe(400);
  });
});
