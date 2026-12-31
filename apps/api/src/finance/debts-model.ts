// Долги из 1С:УНФ («Финансы»): кто должен нам и кому должны мы — по
// контрагентам, с давностью. Здесь только сборка из прочитанного — без 1С,
// поэтому проверяется тестами целиком.
//
// Остаток сворачивается по контрагенту: в 1С оплаты часто не зачтены в акты
// по документам, и тогда у одного клиента висят и «долг», и «аванс» — по
// отдельности они пугают, а разница и есть то, что он должен.
// Давность — по FIFO: оплаты гасят самые старые долги, поэтому открытый
// остаток — это последние начисления; что записями за год не покрыто — старше года.

import { t } from '@avateam/shared';
import type { OnecSettlementBalance, OnecSettlementKind, OnecSettlementRecord } from '../integrations/onec.js';
import { AGE_COLUMNS, addAt, ageIndex, daysBetween, round2, zeroAges } from './age.js';

export type DebtSide = 'receivable' | 'payable';
export interface DebtRow {
  /** receivable — должны нам, payable — должны мы. */
  side: DebtSide;
  /** Регистр расчётов: с покупателями, поставщиками или прочими контрагентами. */
  group: OnecSettlementKind;
  ref: string | null;
  title: string;
  amount: number;
  /** Суммы по давности: до 30 дней, 31–90, 91–365, старше года; вместе — amount. */
  byAge: number[];
  /** Карточка контрагента в ERP (если однозначно сопоставлена). */
  counterpartyId?: number | null;
  /** Сделка или договор в ERP (если у контрагента однозначно привязана одна карточка). */
  caseId?: number | null;
}
export interface DebtTotal { amount: number; byAge: number[]; byGroup: Record<OnecSettlementKind, number>; count: number }
export interface DebtsReport {
  today: string;
  asOf: string | null;
  receivable: DebtTotal;
  payable: DebtTotal;
  rows: DebtRow[];
  /** Регистры, которые не прочитаны: их долгов в отчёте нет — это не «ноль». */
  missing: OnecSettlementKind[];
  error: string | null;
}
export interface DebtsInput {
  today: string;
  asOf: string | null;
  /** По регистру — остатки и записи за год вместе: без записей давность не посчитать. */
  settlements: Partial<Record<OnecSettlementKind, { balances: readonly OnecSettlementBalance[]; records: readonly OnecSettlementRecord[] }>>;
  titles: ReadonlyMap<string, string>;
  error: string | null;
}

const KINDS: readonly OnecSettlementKind[] = ['customers', 'suppliers', 'other'];
/** Копейки от округлений в 1С — не долг. */
const MIN_AMOUNT = 1;

/** Остаток по давности: сначала последние начисления, непокрытое записями — в «старше года». */
export function ageBuckets(amount: number, accruals: ReadonlyArray<{ date: string; amount: number }>, today: string): number[] {
  const out = zeroAges();
  let left = amount;
  for (const a of [...accruals].sort((x, y) => y.date.localeCompare(x.date))) {
    if (left <= 0) break;
    const take = Math.min(left, a.amount);
    addAt(out, ageIndex(daysBetween(a.date, today)), take);
    left -= take;
  }
  addAt(out, AGE_COLUMNS - 1, Math.max(0, left));
  return out.map(round2);
}

/** Плюс у поставщика — наш долг, у покупателя и прочего — долг нам; минус — аванс, наоборот. */
const sideOf = (group: OnecSettlementKind, amount: number): DebtSide =>
  (group === 'suppliers') === (amount > 0) ? 'payable' : 'receivable';

/**
 * Что наращивает остаток этого знака: плюс — приход «Долга» (акт, накладная,
 * у прочих — любой приход), минус — расход «Аванса» (оплата без документа).
 */
function grows(r: OnecSettlementRecord, positive: boolean): boolean {
  if (r.receipt !== positive || r.amount <= 0) return false;
  return r.type === null || r.type === (positive ? 'debt' : 'advance');
}

function rowsOf(group: OnecSettlementKind, input: DebtsInput): DebtRow[] {
  const s = input.settlements[group];
  if (!s) return [];
  const byParty = new Map<string | null, OnecSettlementRecord[]>();
  for (const r of s.records) {
    const list = byParty.get(r.partyRef);
    if (list) list.push(r); else byParty.set(r.partyRef, [r]);
  }
  return s.balances.filter((b) => Math.abs(b.amount) >= MIN_AMOUNT).map((b) => {
    const positive = b.amount > 0, amount = round2(Math.abs(b.amount));
    const accruals = (byParty.get(b.partyRef) ?? []).filter((r) => grows(r, positive));
    const title = (b.partyRef && input.titles.get(b.partyRef)) || (b.partyRef ? t('Без названия в 1С') : t('Контрагент не указан'));
    return { side: sideOf(group, b.amount), group, ref: b.partyRef, title, amount, byAge: ageBuckets(amount, accruals, input.today) };
  });
}

function totalOf(rows: readonly DebtRow[]): DebtTotal {
  const byGroup: Record<OnecSettlementKind, number> = { customers: 0, suppliers: 0, other: 0 };
  const byAge = zeroAges();
  for (const r of rows) {
    byGroup[r.group] += r.amount;
    r.byAge.forEach((v, i) => addAt(byAge, i, v));
  }
  return {
    amount: round2(rows.reduce((s, r) => s + r.amount, 0)), byAge: byAge.map(round2),
    byGroup: { customers: round2(byGroup.customers), suppliers: round2(byGroup.suppliers), other: round2(byGroup.other) },
    count: rows.length,
  };
}

export function buildDebts(input: DebtsInput): DebtsReport {
  const all = KINDS.flatMap((k) => rowsOf(k, input));
  const side = (s: DebtSide) => all.filter((r) => r.side === s).sort((a, b) => b.amount - a.amount);
  const receivable = side('receivable'), payable = side('payable');
  return {
    today: input.today, asOf: input.asOf, receivable: totalOf(receivable), payable: totalOf(payable),
    rows: [...receivable, ...payable], missing: KINDS.filter((k) => !input.settlements[k]), error: input.error,
  };
}
