import { describe, expect, it } from 'vitest';
import { WIP_LIMIT_CODE, assertWipRoom, exceedsWip, wipConflict } from './wip-limit.js';
import type { Db } from '../db.js';

/** GitLab #107: WIP-лимит колонки ограничивает перенос, а не только красит счётчик. */
describe('WIP-лимит колонки', () => {
  const column = { id: 5, name: 'В работе', wipLimit: 1 };
  const dbWith = (n: number): Db & { calls: unknown[][] } => {
    const calls: unknown[][] = [];
    return {
      calls,
      query: async (_text: string, params?: unknown[]) => {
        calls.push(params ?? []);
        return { rows: [{ n }] } as never;
      },
    };
  };

  it('полная колонка — новая карточка сверх лимита; без лимита — всегда можно', () => {
    expect(exceedsWip(1, 1)).toBe(true);
    expect(exceedsWip(2, 1)).toBe(false);
    expect(exceedsWip(null, 10)).toBe(false);
    expect(exceedsWip(0, 10)).toBe(false);
  });

  it('отказ — 409 wip_limit и слова «уже N при пределе M»', () => {
    const e = wipConflict(column, 3) as Error & { status: number; code: string };
    expect(e.status).toBe(409);
    expect(e.code).toBe(WIP_LIMIT_CODE);
    expect(e.message).toBe('В колонке «В работе» уже 3 при пределе 1. Положить сверх предела?');
  });

  it('assertWipRoom считает карточки без переносимой и отказывает в полной колонке', async () => {
    const db = dbWith(1);
    await expect(assertWipRoom(db, column, 42)).rejects.toMatchObject({ status: 409, code: WIP_LIMIT_CODE });
    expect(db.calls[0]).toEqual([5, 42]);
    await expect(assertWipRoom(dbWith(0), column, 42)).resolves.toBeUndefined();
  });

  it('колонка без лимита в базу не ходит', async () => {
    const db = dbWith(99);
    await assertWipRoom(db, { ...column, wipLimit: null }, 1);
    expect(db.calls).toHaveLength(0);
  });
});
