// «Обзор» раздела «Финансы» на данных 1С: деньги за последние 12 месяцев одним
// отчётом и прибыль из БДР. Читается по очереди, а не разом: в 1С одновременно
// не больше трёх запросов.

import { t } from '@avateam/shared';
import { bdrReport, localToday } from './bdr-report.js';
import { ONEC_NOT_CONFIGURED_MESSAGE } from '../integrations/onec-documents.js';
import { lastMonths } from './money-periods.js';
import { moneyReportFor } from './money-report.js';
import { buildOverview, type FinanceOverview, type OverviewProfit } from './overview-model.js';
import { log } from '../logger.js';

const lg = log('finance-overview');

export async function financeOverview(accountId: number, fresh: boolean): Promise<FinanceOverview> {
  const today = await localToday();
  const money = await moneyReportFor(accountId, lastMonths(today, 12), 'item', fresh, today);
  let profit: OverviewProfit | null = null;
  let profitError: string | null = null;
  try {
    const bdr = await bdrReport(accountId, today.year, fresh);
    // Годовой показатель требует полной выборки с января.
    profit = bdr.factError || bdr.factMonths.length !== today.month ? null : {
      year: today.year, income: bdr.income.factTotal, expense: bdr.expense.factTotal,
      profit: bdr.profit.factTotal, months: bdr.factMonths,
    };
    const notConfigured = t('Подключение к 1С не настроено');
    profitError = bdr.factError
      ? (bdr.factError === ONEC_NOT_CONFIGURED_MESSAGE || bdr.factError === notConfigured
        ? notConfigured
        : t('БДР: {v0}', { v0: bdr.factError }))
      : null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    lg.warn({ err: msg }, 'Обзор: прибыль из БДР не посчитана');
    profitError = t('Прибыль из БДР не посчитана: {v0}', { v0: msg });
  }
  return buildOverview({ money, profit, profitError });
}
