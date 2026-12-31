// Остатки для «Хватит ли денег» из 1С:УНФ по запросу — снимком, как в
// fact-cache.ts. Зарплата, налоги, подотчёт, запасы и кредиты — остатки на
// сегодня; дивиденды — обороты денег за прошлый и текущий год. Сбой одного
// чтения не роняет отчёт. В 1С одновременно не больше трёх запросов.

import { i18n, t } from '@avateam/shared';
import type { OnecKeyedBalance, OnecLiquidityRegister, OnecLoanBalance, OnecMoneyMovement } from '../integrations/onec.js';
import { errorText, openReader, RefreshGuard, SnapshotCache } from './fact-cache.js';
import { mapLimited } from './map-limited.js';
import type { MoneyReadOptions } from './money-fact.js';
import { log } from '../logger.js';

const lg = log('finance-liquidity');
const CONCURRENCY = 3;
const REGISTERS: readonly OnecLiquidityRegister[] = ['payroll', 'taxes', 'accountable', 'inventory'];
const TITLE: Record<OnecLiquidityRegister | 'loans' | 'dividends', string> = {
  payroll: i18n('Расчёты с персоналом'), taxes: i18n('Расчёты по налогам'), accountable: i18n('Подотчётные суммы'), inventory: i18n('Запасы'),
  loans: i18n('Кредиты и займы'), dividends: i18n('Движение денег для дивидендов'),
};

export interface LiquiditySnapshot {
  /** null — регистр не прочитан. */
  balances: Record<OnecLiquidityRegister, OnecKeyedBalance[] | null>;
  loans: OnecLoanBalance[] | null;
  /** Движение денег за прошлый и текущий год — для дивидендов; null — не прочитано. */
  years: Array<{ year: number; movements: OnecMoneyMovement[] }> | null;
  fetchedAt: string;
}

const cache = new SnapshotCache<LiquiditySnapshot>();
const guard = new RefreshGuard();

/** Только для тестов: кэш живёт в памяти процесса. */
export function resetLiquidityCache(): void {
  cache.clear();
  guard.clear();
}

const empty = (): LiquiditySnapshot => ({
  balances: { payroll: null, taxes: null, accountable: null, inventory: null }, loans: null, years: null, fetchedAt: '',
});

/** Остатки на сегодня и движение денег за прошлый и текущий год; today — ГГГГ-ММ-ДД. */
export async function liquidityFact(
  accountId: number, today: string, opts: MoneyReadOptions = {},
): Promise<{ snapshot: LiquiditySnapshot; error: string | null }> {
  const now = opts.now ?? Date.now;
  if (opts.fresh && guard.allow(accountId, now())) cache.drop(accountId);
  const reader = openReader(accountId, opts);
  if (typeof reader === 'string') return { snapshot: empty(), error: reader };
  const year = Number(today.slice(0, 4));
  const { value, problems, fresh } = await cache.get(accountId, now, async (problems) => {
    const attempt = async <T>(what: keyof typeof TITLE, read: () => Promise<T>): Promise<T | null> => {
      try { return await read(); } catch (e) {
        problems.push(t('{v0} из 1С не получены: {v1}', { v0: t(TITLE[what]), v1: errorText(e) }));
        return null;
      }
    };
    const yearPeriod = (y: number) => ({ from: new Date(Date.UTC(y, 0, 1)), to: new Date(`${y === year ? today : `${y}-12-31`}T23:59:59Z`) });
    const tasks: Array<() => Promise<unknown>> = [
      ...REGISTERS.map((r) => () => attempt(r, () => reader.registerBalances(r))),
      () => attempt('loans', () => reader.loanBalances()),
      // Годы — по очереди: задача занимает одно место из трёх одновременных запросов.
      () => attempt('dividends', async () => {
        const years: Array<{ year: number; movements: OnecMoneyMovement[] }> = [];
        for (const y of [year - 1, year]) years.push({ year: y, movements: await reader.moneyMovements(yearPeriod(y)) });
        return years;
      }),
    ];
    const got = await mapLimited(tasks, CONCURRENCY, (t) => t());
    const balances = Object.fromEntries(REGISTERS.map((r, i) => [r, got[i] as OnecKeyedBalance[] | null])) as LiquiditySnapshot['balances'];
    return {
      balances, loans: got[REGISTERS.length] as OnecLoanBalance[] | null,
      years: got[REGISTERS.length + 1] as LiquiditySnapshot['years'], fetchedAt: new Date(now()).toISOString(),
    };
  });
  if (fresh) for (const p of problems) lg.warn({ err: p }, 'Ликвидность: часть данных 1С не получена');
  return { snapshot: value, error: problems.length ? problems.join('. ') : null };
}
