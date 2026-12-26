import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OnecLiquidityRegister, OnecPeriod, OnecReader } from '../integrations/onec.js';
import { liquidityFact, resetLiquidityCache } from './liquidity-fact.js';

// Остатки для «Хватит ли денег»: снимок 5 минут, со сбоем — 30 секунд, «Обновить»
// не чаще раза в 30 секунд, в 1С не больше трёх запросов сразу; дивиденды —
// движение денег за прошлый год целиком и текущий — по сегодняшний день.

function fakeReader(fail: OnecLiquidityRegister | null = null) {
  let inFlight = 0;
  const flight = { max: 0 };
  const track = async <T>(fn: () => T): Promise<T> => {
    inFlight += 1; flight.max = Math.max(flight.max, inFlight);
    try { await new Promise((r) => setTimeout(r, 1)); return fn(); } finally { inFlight -= 1; }
  };
  const reader = {
    registerBalances: vi.fn((r: OnecLiquidityRegister) => track(() => {
      if (r === fail) throw new Error('1C returned HTTP 401 (x)');
      return [{ ref: null, amount: r === 'payroll' ? -100 : 10 }];
    })),
    loanBalances: vi.fn(() => track(() => [{ contractRef: null, kind: 'КредитПолученный', principal: -5, interest: 0 }])),
    moneyMovements: vi.fn((_p: OnecPeriod) => track(() => [])),
  };
  return { reader, flight, readerFor: () => reader as unknown as OnecReader };
}

beforeEach(() => { resetLiquidityCache(); });

describe('liquidity balances from 1C', () => {
  it('reads four registers, loans and two years of money at most three at a time, cached for 5 minutes', async () => {
    const f = fakeReader();
    let t = 1_000_000;
    const got = await liquidityFact(1, '2026-10-29', { readerFor: f.readerFor, now: () => t });
    expect(got.error).toBeNull();
    expect(got.snapshot.balances.payroll).toEqual([{ ref: null, amount: -100 }]);
    expect(got.snapshot.loans).toHaveLength(1);
    expect(got.snapshot.years?.map((y) => y.year)).toEqual([2025, 2026]);
    const periods = f.reader.moneyMovements.mock.calls.map(([p]) => [p.from.toISOString(), p.to.toISOString()]);
    expect(periods).toEqual([
      ['2025-01-01T00:00:00.000Z', '2025-12-31T23:59:59.000Z'], ['2026-01-01T00:00:00.000Z', '2026-10-29T23:59:59.000Z'],
    ]);
    expect(f.flight.max).toBeLessThanOrEqual(3);
    t += 4 * 60_000;
    await liquidityFact(1, '2026-10-29', { readerFor: f.readerFor, now: () => t });
    expect(f.reader.registerBalances).toHaveBeenCalledTimes(4);
  });

  it('keeps the rest when a register is closed to the integration, and retries after 30 seconds', async () => {
    const f = fakeReader('taxes');
    let t = 1_000_000;
    const got = await liquidityFact(1, '2026-10-29', { readerFor: f.readerFor, now: () => t });
    expect(got.snapshot.balances.taxes).toBeNull();
    expect(got.snapshot.balances.inventory).toEqual([{ ref: null, amount: 10 }]);
    expect(got.error).toContain('Расчёты по налогам из 1С не получены');
    t += 10_000;
    await liquidityFact(1, '2026-10-29', { readerFor: f.readerFor, now: () => t, fresh: true });
    expect(f.reader.registerBalances).toHaveBeenCalledTimes(8);
    t += 10_000;
    await liquidityFact(1, '2026-10-29', { readerFor: f.readerFor, now: () => t, fresh: true });
    expect(f.reader.registerBalances).toHaveBeenCalledTimes(8);
  });
});
