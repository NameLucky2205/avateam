// Долги и платёжный календарь из 1С («Финансы»). «Сегодня» — по поясу
// организации: от него считаются сроки оплаты и давность долгов.

import { t } from '@avateam/shared';
import { localDay } from './bdr-report.js';
import { buildCalendar, usualFlows, type CalendarInput, type CalendarReport } from './calendar-model.js';
import { buildDebts, type DebtsReport } from './debts-model.js';
import { round2 } from './age.js';
import { moneyFact } from './money-fact.js';
import { factFilter, isTransferItem, monthsWithUnknownItems } from './money-model.js';
import { factScenarioRefs } from './scenarios.js';
import { lastMonths } from './money-periods.js';
import { debtsFact, invoicesFact, type DebtsSnapshot } from './settlements-fact.js';
import { moneyPlanByMonth } from './money-plan.js';
import { errorText } from './fact-cache.js';
import { archivedOnecInvoiceRefs } from '../document-workflows/invoice-archive.js';
import { enrichCalendarItems, enrichDebtsRows } from './erp-links.js';

/** Сколько прошлых месяцев факта берём для «обычных оборотов». */
const USUAL_MONTHS = 3;

const parseDay = (day: string) => ({ year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) });

export async function debtsReport(accountId: number, fresh: boolean): Promise<DebtsReport> {
  const today = await localDay();
  const fact = await debtsFact(accountId, today, { fresh });
  const report = buildDebts({
    today, asOf: fact.snapshot.fetchedAt || null, settlements: fact.snapshot.settlements, titles: fact.titles, error: fact.error,
  });
  return { ...report, rows: await enrichDebtsRows(accountId, report.rows) };
}

/** Прошлые полные месяцы — текущий не закончился, и его выплаты занизили бы среднее. */
function pastMonths(today: string) {
  const { year, month } = parseDay(today);
  const prev = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  return lastMonths(prev, USUAL_MONTHS);
}

/**
 * Авансы без зачёта по контрагенту: минус в расчётах с покупателем — он
 * заплатил вперёд, с поставщиком — мы. Без обоих регистров не считаем: пометка
 * «возможно, уже оплачено» по половине контрагентов вводила бы в заблуждение.
 */
function advancesOf(settlements: DebtsSnapshot['settlements']): CalendarInput['advances'] {
  const { customers, suppliers } = settlements;
  if (!customers || !suppliers) return null;
  const negative = (rows: typeof customers.balances) =>
    new Map(rows.filter((b) => b.partyRef && b.amount < 0).map((b): [string, number] => [b.partyRef as string, -b.amount]));
  return { income: negative(customers.balances), outcome: negative(suppliers.balances) };
}

export async function calendarReport(accountId: number, weeks: number, fresh: boolean): Promise<CalendarReport> {
  const today = await localDay();
  // По шагам, чтобы в 1С не уходило больше трёх запросов сразу: счета, расчёты, потом деньги.
  const invoices = await invoicesFact(accountId, { fresh });
  // Счета покупателей, убранные в архив в ERP, календарь не ждёт (1С о них не знает).
  const archived = await archivedOnecInvoiceRefs(accountId);
  const liveInvoices = invoices.snapshot.invoices
    .filter(({ doc }) => doc.kind !== 'customer' || !archived.has(doc.ref.toLowerCase()));
  const debts = await debtsFact(accountId, today, { fresh });
  const month = today.slice(0, 7);
  const periods = [...pastMonths(today), { ...parseDay(today), key: month }];
  const money = await moneyFact(accountId, periods, parseDay(today), { fresh });
  // Пустой ответ не подтверждает нулевой остаток. Явный ноль на счёте учитываем.
  const opening = money.balances?.length && money.balances.every((b) => Number.isFinite(b.amount))
    ? round2(money.balances.reduce((s, b) => s + b.amount, 0)) : null;
  // Без справочника статей переводы и план от факта не отделить — оценка была бы завышена.
  const { scenarios, items } = money.reference;
  const unknown = !factScenarioRefs(scenarios).size && money.months.some((m) => m.movements.some((v) => v.scenarioRef !== null));
  const isFact = factFilter(scenarios);
  const monthsWithMissingItems = monthsWithUnknownItems(money.months, items, isFact);
  const history = money.months.filter((m) => m.key !== month && !monthsWithMissingItems.includes(m.key));
  const usual = items.size && !unknown ? usualFlows(history, items, scenarios) : null;
  const current = money.months.find((m) => m.key === month);
  const actual = current && items.size && !unknown && !monthsWithMissingItems.includes(month) ? { income: 0, outcome: 0 } : null;
  if (actual && current) {
    for (const mv of current.movements) {
      if (!isFact(mv.scenarioRef) || isTransferItem(mv.itemRef ? items.get(mv.itemRef) : undefined)) continue;
      actual.income += mv.income;
      actual.outcome += mv.outcome;
    }
  }
  // План по деньгам владельца — на этот и следующий год: горизонт календаря до 26 недель.
  const year = parseDay(today).year;
  let plan: CalendarInput['plan'] = null, planError: string | null = null;
  try { plan = await moneyPlanByMonth([year, year + 1]); } catch (e) { planError = t('План денег не прочитан: {v0}', { v0: errorText(e) }); }
  const notConfigured = t('Подключение к 1С не настроено');
  const rawErrors = [invoices.error, debts.error, money.error, planError,
    monthsWithMissingItems.length ? t('В 1С не найдена часть статей ДДС. Из сверки плана и оценки оборотов исключены месяцы {v0}.', { v0: monthsWithMissingItems.join(', ') }) : null,
    unknown ? t('Сценарии 1С не определены. Оценка по прошлым месяцам отключена.') : null,
    !actual && plan?.has(month) ? t('Факт текущего месяца недоступен. Остаток месячного плана в прогноз не включён.') : null]
    .filter((item): item is string => Boolean(item))
    .map((item) => {
      const trimmed = item.trim();
      if (
        trimmed === notConfigured
        || /^Подключение к 1С не настроено(?::\s*(?:1C |Invalid 1C |Missing |ONEC_).*)?$/i.test(trimmed)
        || /^(?:1C\s+(?:connection\s+is\s+not\s+assigned|is\s+not\s+configured)|Invalid\s+1C|Missing\s+1C|ONEC_)/i.test(trimmed)
      ) {
        return notConfigured;
      }
      return trimmed;
    });
  const report = buildCalendar({
    today, weeks, asOf: invoices.snapshot.fetchedAt || null, opening, invoices: liveInvoices, titles: invoices.titles,
    invoicesIncomplete: invoices.incomplete || !invoices.snapshot.fetchedAt,
    usual, plan, actual, advances: advancesOf(debts.snapshot.settlements),
    error: [...new Set(rawErrors)].join('. ') || null,
  });
  return { ...report, items: await enrichCalendarItems(accountId, report.items) };
}
