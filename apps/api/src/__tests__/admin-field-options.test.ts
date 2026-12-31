import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  accountId: vi.fn(async () => 7),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: vi.fn(),
}));
vi.mock('../metamodel.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../metamodel.js')>();
  return {
    ...actual,
    accountId: mocks.accountId,
  };
});

const { adminRouter, normalizeFieldOptions } = await import('../admin.js');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountId.mockResolvedValue(7);
});

describe('#672 normalizeFieldOptions normalizes currency code for money/currency fields', () => {
  it('uppercases and trims currency option without mutating input', () => {
    const input = { currency: ' cny ', min: 0 };
    const result = normalizeFieldOptions('money', input);
    expect(result).toEqual({ currency: 'CNY', min: 0 });
    expect(result).not.toBe(input);
    expect(input.currency).toBe(' cny ');
  });

  it('removes blank currency option for currency composite field', () => {
    expect(normalizeFieldOptions('currency', { currency: '   ', required: true })).toEqual({ required: true });
  });

  it('rejects non-ISO currency codes with status 400', () => {
    for (const bad of ['US', 'USDT', '123', 'RU1', '₽', 'US$', 123, ['USD']]) {
      let err: unknown;
      try {
        normalizeFieldOptions('money', { currency: bad });
      } catch (e) {
        err = e;
      }
      expect(err, `expected 400 for ${JSON.stringify(bad)}`).toBeInstanceOf(Error);
      expect((err as { status?: number }).status, String(bad)).toBe(400);
    }
  });

  it('leaves non-money fields untouched', () => {
    const input = { currency: 'cny', values: ['a'] };
    expect(normalizeFieldOptions('string', input)).toBe(input);
  });
});

describe('PATCH /api/fields/:id — tenant scope и валидация options.currency', () => {
  it('скоупит SELECT и UPDATE fields по account_id и отклоняет невалидную валюту с 400', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', adminRouter);
    app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.status ?? 500).json({ error: err.message });
    });

    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    try {
      mocks.poolQuery.mockResolvedValueOnce({ rows: [{ objectTypeId: 3, key: 'amount', type: 'money' }] });
      mocks.poolQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      const ok = await fetch(`${base}/api/fields/42`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Сумма', options: { currency: ' eur ' } }),
      });
      expect(ok.status).toBe(200);
      expect(mocks.poolQuery).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('WHERE f.id = $1 AND f.account_id = $2'),
        [42, 7],
      );
      expect(mocks.poolQuery).toHaveBeenNthCalledWith(
        2,
        'UPDATE fields SET name=$1, options=$2 WHERE id=$3 AND account_id=$4',
        ['Сумма', JSON.stringify({ currency: 'EUR' }), 42, 7],
      );

      mocks.poolQuery.mockReset();
      mocks.poolQuery.mockResolvedValueOnce({ rows: [{ objectTypeId: 3, key: 'amount', type: 'money' }] });
      const bad = await fetch(`${base}/api/fields/42`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ options: { currency: 'INVALID' } }),
      });
      expect(bad.status).toBe(400);
      expect(mocks.poolQuery).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
