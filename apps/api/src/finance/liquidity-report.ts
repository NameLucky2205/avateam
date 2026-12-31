// «Хватит ли денег» («Финансы»): деньги и живые расчёты против ближайших долгов
// и список того, что в 1С не закрыто. «Сегодня» — по поясу организации.

import { t } from '@avateam/shared';
import { localDay } from './bdr-report.js';
import { ONEC_NOT_CONFIGURED_MESSAGE } from '../integrations/onec-documents.js';
import { bdrArticles } from './bdr-fact.js';
import type { BdrArticle } from './bdr-model.js';
import { buildDebts } from './debts-model.js';
import { errorText } from './fact-cache.js';
import { liquidityFact } from './liquidity-fact.js';
import { buildLiquidity, dividendsOf, inventoryRows, type LiquidityReport } from './liquidity-model.js';
import { moneyFact } from './money-fact.js';
import { round2 } from './age.js';
import { debtsFact } from './settlements-fact.js';

export async function liquidityReport(accountId: number, fresh: boolean): Promise<LiquidityReport> {
  const today = await localDay();
  const ym = { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) };
  // По шагам, чтобы в 1С не уходило больше трёх запросов сразу: расчёты, деньги, остальные регистры.
  const debts = await debtsFact(accountId, today, { fresh });
  const money = await moneyFact(accountId, [], ym, { fresh });
  const liquidity = await liquidityFact(accountId, today, { fresh });
  let articles: Map<string, BdrArticle> | null = null, articlesError: string | null = null;
  try { articles = await bdrArticles(accountId); } catch (e) {
    const msg = errorText(e);
    articlesError = msg === ONEC_NOT_CONFIGURED_MESSAGE
      ? t('Подключение к 1С не настроено')
      : t('План счетов из 1С не получен: {v0}', { v0: msg });
  }
  const { snapshot } = liquidity;
  const settled = buildDebts({ today, asOf: null, settlements: debts.snapshot.settlements, titles: new Map(), error: null });
  return buildLiquidity({
    today, asOf: snapshot.fetchedAt || null,
    cash: money.balances ? round2(money.balances.reduce((s, b) => s + b.amount, 0)) : null,
    debts: { rows: settled.rows, missing: settled.missing },
    payroll: snapshot.balances.payroll, taxes: snapshot.balances.taxes, accountable: snapshot.balances.accountable,
    inventory: snapshot.balances.inventory ? inventoryRows(snapshot.balances.inventory, articles) : null,
    loans: snapshot.loans,
    // Без справочника статей дивиденды не отличить от прочих выплат.
    dividends: snapshot.years && money.reference.items.size > 0
      ? dividendsOf(snapshot.years, money.reference.items, money.reference.scenarios) : null,
    // Нет подключения к 1С — все три чтения скажут одно и то же: повторы убираем.
    error: [...new Set([debts.error, money.error, liquidity.error, articlesError].filter(Boolean))].join('. ') || null,
  });
}
