// Оценка покрытия всех обязательств. По возрасту начисления нельзя узнать срок платежа.
// Старую дебиторскую задолженность не считаем ликвидным активом. Незакрытые
// обязательства остаются в расчёте и отдельно показываются для сверки.
import type {
  OnecCatalogItem, OnecKeyedBalance, OnecLoanBalance, OnecMoneyMovement, OnecSettlementKind,
} from '../integrations/onec.js';
import { AGE_COLUMNS, round2 } from './age.js';
import type { DebtRow, DebtSide } from './debts-model.js';
import { factFilter } from './money-model.js';

export type LiquidityLineKey =
  | 'cash' | 'customers' | 'otherReceivable' | 'loansGiven' | 'supplierAdvances'
  | 'suppliers' | 'customerAdvances' | 'otherPayable' | 'loans' | 'payroll' | 'taxes' | 'accountable';
export interface LiquidityLine { key: LiquidityLineKey; title: string; amount: number; hint: string }
export interface LiquidityIssue { key: string; title: string; amount: number; action: string }
export interface LiquidityTotals {
  /** null — остатки денег не прочитаны. */
  cash: number | null;
  /** Деньги и долги покупателей и прочих до года — то, что станет деньгами. */
  quick: number;
  /** То же плюс авансы поставщикам до года: они придут работой или товаром. */
  current: number;
  /** Обязательства по данным 1С независимо от возраста. */
  debts: number;
  /** Запас прочности: current минус debts. */
  workingCapital: number;
}
export interface LiquidityReport {
  today: string;
  asOf: string | null;
  assets: LiquidityLine[];
  liabilities: LiquidityLine[];
  totals: LiquidityTotals;
  /** Абсолютная, быстрая и текущая ликвидность; null — долгов нет или не всё, что в них входит, прочитано. */
  ratios: { absolute: number | null; quick: number | null; current: number | null };
  /** Зарплата и налоги прочитаны, а к уплате там ничего: в 1С их не начисляют. */
  noAccruals: boolean;
  issues: LiquidityIssue[];
  issuesTotal: number;
  /** Выплачено собственникам по статьям ДДС с «дивиденд» в названии; null — не прочитано. */
  dividends: Array<{ year: number; amount: number }> | null;
  /** Что не прочитано из 1С: без этого цифры неполные. */
  missing: string[];
  error: string | null;
}
export interface LiquidityInput {
  today: string;
  asOf: string | null;
  cash: number | null;
  debts: { rows: readonly DebtRow[]; missing: readonly OnecSettlementKind[] } | null;
  payroll: readonly OnecKeyedBalance[] | null;
  taxes: readonly OnecKeyedBalance[] | null;
  accountable: readonly OnecKeyedBalance[] | null;
  inventory: readonly InventoryRow[] | null;
  loans: readonly OnecLoanBalance[] | null;
  dividends: Array<{ year: number; amount: number }> | null;
  error: string | null;
}

/** Остаток запасов по счёту учёта; code и title — из плана счетов, null — не получены. */
export interface InventoryRow { ref: string | null; code: string | null; title: string | null; amount: number }

/** Копейки от округлений 1С — не долг и не вопрос бухгалтеру. */
const MIN_AMOUNT = 1;
/** Счета затрат производства: их закрывают на себестоимость, а не инвентаризацией. */
const PRODUCTION_CODE = /^(20|23|25|26|29)(\.|$)/;
const DIVIDEND_ITEM = /дивиденд/i;
/** Займ выдали мы (сотруднику, другой фирме) — плюс по нему наш актив, а не переплата. */
const ISSUED_LOAN = /выдан|предоставл|сотрудник/i;
const issued = (l: OnecLoanBalance) => ISSUED_LOAN.test(l.kind);
const GROUP_MISSING: Record<OnecSettlementKind, string> = {
  customers: 'расчёты с покупателями', suppliers: 'расчёты с поставщиками', other: 'расчёты с прочими контрагентами',
};

const sum = (values: readonly number[]) => values.reduce((s, v) => s + v, 0);
const positive = (rows: readonly OnecKeyedBalance[] | null) => sum((rows ?? []).filter((r) => r.amount > 0).map((r) => r.amount));
const negative = (rows: readonly OnecKeyedBalance[] | null) => -sum((rows ?? []).filter((r) => r.amount < 0).map((r) => r.amount));

/** Часть долгов стороны и группы: «до года» — первые колонки давности, «старше» — последняя. */
function part(input: LiquidityInput, side: DebtSide, group: OnecSettlementKind | null, stale: boolean): number {
  const rows = (input.debts?.rows ?? []).filter((r) => r.side === side && (group === null || r.group === group));
  return sum(rows.map((r) => (stale ? r.byAge[AGE_COLUMNS - 1] ?? 0 : sum(r.byAge.slice(0, AGE_COLUMNS - 1)))));
}

function linesOf(input: LiquidityInput): { assets: LiquidityLine[]; liabilities: LiquidityLine[] } {
  const receivable = (group: OnecSettlementKind) => round2(part(input, 'receivable', group, false));
  const payable = (group: OnecSettlementKind) => round2(part(input, 'payable', group, false) + part(input, 'payable', group, true));
  const received = (input.loans ?? []).filter((l) => !issued(l)), given = (input.loans ?? []).filter(issued);
  const loans = sum(received.map((l) => Math.max(0, -l.principal) + Math.max(0, -l.interest)));
  const loansGiven = sum(given.map((l) => Math.max(0, l.principal) + Math.max(0, l.interest)));
  const assets: LiquidityLine[] = [
    { key: 'cash', title: 'Деньги на счетах и в кассе', amount: round2(input.cash ?? 0), hint: 'Остаток на сегодня' },
    { key: 'customers', title: 'Покупатели должны', amount: receivable('customers'), hint: 'Акты и накладные не старше года' },
    { key: 'otherReceivable', title: 'Прочие должны', amount: receivable('other'), hint: 'Расчёты с прочими контрагентами — не старше года' },
    { key: 'loansGiven', title: 'Займы выданные', amount: round2(loansGiven), hint: 'Основной долг и проценты по займам, которые выдали мы' },
    { key: 'supplierAdvances', title: 'Авансы поставщикам', amount: receivable('suppliers'), hint: 'Деньгами не вернутся — придут работой или товаром' },
  ];
  const liabilities: LiquidityLine[] = [
    { key: 'suppliers', title: 'Поставщикам', amount: payable('suppliers'), hint: 'Все непогашенные обязательства поставщикам' },
    { key: 'customerAdvances', title: 'Авансы покупателей', amount: payable('customers'), hint: 'Покупатель заплатил — должны работу, не деньги' },
    { key: 'otherPayable', title: 'Прочим', amount: payable('other'), hint: 'Все непогашенные обязательства прочим контрагентам' },
    { key: 'loans', title: 'Кредиты и займы', amount: round2(loans), hint: 'Весь основной долг и проценты: графика платежей в 1С нет' },
    { key: 'payroll', title: 'Зарплата к выплате', amount: round2(positive(input.payroll)), hint: 'Начислено и не выплачено' },
    { key: 'taxes', title: 'Налоги к уплате', amount: round2(positive(input.taxes)), hint: 'Начислено и не уплачено' },
    { key: 'accountable', title: 'Перерасход подотчётных', amount: round2(negative(input.accountable)), hint: 'Сотрудник потратил своё — вернуть ему' },
  ];
  // Займы выданные, зарплата, налоги и перерасход бывают пустыми целиком — тогда строку не показываем.
  const optional = new Set<LiquidityLineKey>(['loansGiven', 'payroll', 'taxes', 'accountable']);
  const shown = (l: LiquidityLine) => !optional.has(l.key) || l.amount >= MIN_AMOUNT;
  return { assets: assets.filter(shown), liabilities: liabilities.filter(shown) };
}

function issuesOf(input: LiquidityInput): LiquidityIssue[] {
  const settle = 'Сверить с контрагентами: провести акты и накладные, зачесть оплаты; безнадёжное — списать';
  const list: LiquidityIssue[] = [
    { key: 'stale:receivable', title: 'Долги нам старше года', amount: part(input, 'receivable', null, true), action: settle },
    { key: 'stale:payable', title: 'Наши долги старше года (учтены в обязательствах)', amount: part(input, 'payable', null, true), action: settle },
    {
      key: 'payrollPaid', title: 'Зарплата выплачена без начислений', amount: negative(input.payroll),
      action: 'Провести начисления зарплаты за прошлые периоды — без них расходы на зарплату не видны',
    },
    {
      key: 'taxesPaid', title: 'Налоги уплачены без начислений', amount: negative(input.taxes),
      action: 'Провести начисление налогов или зачесть уплату по единому налоговому счёту',
    },
    {
      key: 'accountable', title: 'Выдано под отчёт и не закрыто', amount: positive(input.accountable),
      action: 'Получить авансовые отчёты или вернуть деньги',
    },
    ...(input.inventory ?? []).map((i): LiquidityIssue => ({
      key: `inventory:${i.code ?? i.ref ?? 'none'}`,
      title: i.code ? `${i.title ?? 'Запасы'} (счёт ${i.code})` : i.ref ? 'Запасы на счёте учёта (название не получено)' : 'Запасы без счёта учёта',
      amount: i.amount,
      action: i.code && PRODUCTION_CODE.test(i.code)
        ? 'Закрыть месяц: списать затраты на себестоимость'
        : 'Сверить с остатками на складе: чего нет — списать; затраты производства — закрыть на себестоимость',
    })),
    {
      key: 'loanOverpaid', title: 'По кредитам оплачено больше долга',
      amount: sum((input.loans ?? []).filter((l) => !issued(l)).map((l) => Math.max(0, l.principal))),
      action: 'Проверить договор и график платежей',
    },
    {
      key: 'loanInterest', title: 'Проценты уплачены без начисления',
      amount: sum((input.loans ?? []).filter((l) => !issued(l)).map((l) => Math.max(0, l.interest))),
      action: 'Провести начисление процентов по кредиту',
    },
  ];
  return list
    .filter((i) => i.amount >= MIN_AMOUNT)
    .map((i) => ({ ...i, amount: round2(i.amount) }))
    .sort((a, b) => b.amount - a.amount);
}

function missingOf(input: LiquidityInput): string[] {
  const out: string[] = [];
  if (input.cash === null) out.push('остатки денег');
  if (input.debts === null) out.push('расчёты с контрагентами');
  else out.push(...input.debts.missing.map((g) => GROUP_MISSING[g]));
  const parts: Array<[unknown, string]> = [
    [input.payroll, 'расчёты с персоналом'], [input.taxes, 'расчёты по налогам'], [input.accountable, 'подотчётные суммы'],
    [input.inventory, 'запасы'], [input.loans, 'кредиты и займы'],
  ];
  return [...out, ...parts.filter(([v]) => v === null).map(([, name]) => name)];
}

const ratio = (a: number, b: number) => Math.round((a / b) * 100) / 100;

export function buildLiquidity(input: LiquidityInput): LiquidityReport {
  const { assets, liabilities } = linesOf(input);
  const amount = (key: LiquidityLineKey) => assets.find((l) => l.key === key)?.amount ?? 0;
  const cash = amount('cash'), quick = cash + amount('customers') + amount('otherReceivable');
  const current = quick + amount('loansGiven') + amount('supplierAdvances'), debts = sum(liabilities.map((l) => l.amount));
  const issues = issuesOf(input);
  // Не прочитано то, из чего складываются деньги или долги, — коэффициенты были бы спокойнее, чем есть.
  const complete = input.cash !== null && input.debts !== null && input.debts.missing.length === 0
    && input.payroll !== null && input.taxes !== null && input.accountable !== null && input.loans !== null;
  const can = complete && debts >= MIN_AMOUNT;
  return {
    today: input.today, asOf: input.asOf, assets, liabilities,
    totals: {
      cash: input.cash === null ? null : cash, quick: round2(quick), current: round2(current),
      debts: round2(debts), workingCapital: round2(current - debts),
    },
    ratios: { absolute: can ? ratio(cash, debts) : null, quick: can ? ratio(quick, debts) : null, current: can ? ratio(current, debts) : null },
    noAccruals: input.payroll !== null && input.taxes !== null && positive(input.payroll) < MIN_AMOUNT && positive(input.taxes) < MIN_AMOUNT,
    issues, issuesTotal: round2(sum(issues.map((i) => i.amount))), dividends: input.dividends, missing: missingOf(input), error: input.error,
  };
}

/** Строки запасов с названиями счетов из плана счетов; плана нет — коды неизвестны. */
export function inventoryRows(
  balances: readonly OnecKeyedBalance[], accounts: ReadonlyMap<string, { code: string; title: string }> | null,
): InventoryRow[] {
  return balances.map((b) => {
    const a = b.ref ? accounts?.get(b.ref) : undefined;
    return { ref: b.ref, code: a?.code ?? null, title: a?.title ?? null, amount: b.amount };
  });
}

/** Выплаты собственникам по годам: факт по статьям ДДС с «дивиденд» в названии. */
export function dividendsOf(
  years: ReadonlyArray<{ year: number; movements: readonly OnecMoneyMovement[] }>,
  items: ReadonlyMap<string, OnecCatalogItem>, scenarios: readonly OnecCatalogItem[],
): Array<{ year: number; amount: number }> {
  const isFact = factFilter(scenarios);
  const isDividend = (ref: string | null) => !!ref && DIVIDEND_ITEM.test(items.get(ref)?.title ?? '');
  return years.map(({ year, movements }) => ({
    year, amount: round2(sum(movements.filter((m) => isFact(m.scenarioRef) && isDividend(m.itemRef)).map((m) => m.outcome))),
  }));
}
