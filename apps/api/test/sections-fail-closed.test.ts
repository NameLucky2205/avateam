import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { pool } from '../src/db.js';
import { sectionGate } from '../src/sections.js';

afterEach(() => vi.restoreAllMocks());

describe('гейт разделов при ошибке чтения прав', () => {
  it('передаёт ошибку обработчику и не открывает раздел', async () => {
    const failure = new Error('temporary permission-store failure');
    vi.spyOn(pool, 'query').mockRejectedValue(failure);
    const req = { path: '/mail/threads', auth: { userId: 42 } } as Request;
    const res = {} as Response;
    const next = vi.fn() as unknown as NextFunction;

    await sectionGate(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(failure);
  });
});
