import { describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ current: 'unset', owner: 'unset', calls: [] as Array<{ text: string; params?: unknown[] }> }));
vi.mock('pg', () => ({
  default: {
    types: { setTypeParser: () => {} },
    Pool: class {
      async connect() {
        return {
          async query(text: string, params?: unknown[]) {
            fixture.calls.push({ text, params });
            if (text.includes("set_config('app.current_account'")) {
              fixture.current = String(params?.[0]);
              fixture.owner = String(params?.[1]);
            }
            return { rows: [{ account: fixture.current }] };
          },
          release() {},
        };
      }
      async end() {}
      // db.ts подписывается на 'error' простаивающих соединений.
      on() { return this; }
    },
  },
}));

import { pool, runWithAccount } from '../db.js';

describe('контекст аккаунта в соединении приложения', () => {
  it('ставит оба контекста одним кругом до БД, без сохранения старого владельца финансов', async () => {
    const previous = process.env.FINANCE_OWNER_ACCOUNT_ID;
    fixture.calls = [];
    try {
      process.env.FINANCE_OWNER_ACCOUNT_ID = '38';
      await runWithAccount(7, () => pool.query('SELECT 1'));
      expect(fixture.current).toBe('7');
      expect(fixture.owner).toBe('38');
      expect(fixture.calls).toHaveLength(2); // одна установка + прикладной SQL
      expect(fixture.calls[0]?.text).toContain("set_config('app.finance_owner_account'");
      delete process.env.FINANCE_OWNER_ACCOUNT_ID;
      await runWithAccount(8, () => pool.query('SELECT 1'));
      expect(fixture.current).toBe('8');
      expect(fixture.owner).toBe('0');
    } finally {
      if (previous === undefined) delete process.env.FINANCE_OWNER_ACCOUNT_ID;
      else process.env.FINANCE_OWNER_ACCOUNT_ID = previous;
    }
  });
  it('сбрасывает старый tenant при checkout без ALS', async () => {
    await runWithAccount(1, () => pool.query('SELECT 1'));
    expect(fixture.current).toBe('1');
    await runWithAccount(38, () => pool.query('SELECT 1'));
    expect(fixture.current).toBe('38');
    expect((await pool.query('SELECT 1')).rows[0].account).toBe('1');
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const result = await pool.query('SELECT 1');
      expect(result.rows[0].account).toBe('0');
      const client = await pool.connect();
      expect(fixture.current).toBe('0');
      client.release();
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  });
});
