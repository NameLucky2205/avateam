/**
 * Сальдо расчётов с клиентами из 1С и сверка с долгом ERP (0136).
 *
 * Синхронизация сохраняет остатки регистра «Расчёты с покупателями» по ИНН;
 * окно «Сверка с 1С» сравнивает их с «выставлено минус оплачено» по документам
 * 1С в ERP. Сверка только показывает — ни ERP, ни 1С не меняет.
 */
import {
  RECONCILIATION_TOLERANCE, UNISSUED_INVOICE_STATES, type OnecReconciliation, type OnecReconciliationRow, type OnecReconciliationSide,
} from '@avateam/shared';
import type { Db } from '../db.js';
import { pool } from '../db.js';
import type { OnecCustomerBalance } from './onec.js';

export interface PartyBalance { inn: string; debt: number; advance: number }

export interface OnecReconciliationCurrencySide extends OnecReconciliationSide {
  /** ISO-код валюты документов ERP ('RUB', 'USD', ...) или null, если валюта в 1С не указана. */
  currency: string | null;
}

export interface OnecReconciliationCurrencyRow extends OnecReconciliationRow {
  currency: string | null;
  /** true только для RUB: сальдо 1С хранится в управленческой валюте (RUB) и сопоставимо напрямую. */
  comparableWithOnec: boolean;
  /** У этого ИНН есть документы в других валютах — сальдо 1С в рублях может включать их эквивалент. */
  hasOtherCurrencies: boolean;
}

export interface OnecReconciliationCurrencyTotal {
  currency: string | null;
  erpDebt: number;
  onecBalance: number | null;
  difference: number | null;
}

export interface OnecReconciliationWithCurrencies extends OnecReconciliation {
  rows: OnecReconciliationCurrencyRow[];
  totalsByCurrency: OnecReconciliationCurrencyTotal[];
}

const kopecks = (value: number): number => Math.round(value * 100) / 100;
const FOREIGN_TOLERANCE = 0.01;

function normalizeCurrency(code: string | null | undefined): string | null {
  const trimmed = code?.trim().toUpperCase() ?? '';
  return trimmed ? trimmed : null;
}

function currencyRank(currency: string | null): number {
  if (currency === 'RUB') return 0;
  if (currency !== null) return 1;
  return 2;
}

/**
 * Сверка по клиентам с разделением по валютам (#582).
 * Документы разных валют никогда не складываются между собой. Сальдо 1С
 * («Расчёты с покупателями») хранится в рублях, поэтому напрямую сверяется
 * только с RUB-документами ERP; валютные и безвалютные документы выводятся
 * отдельными строками и не могут замаскировать расхождение.
 */
export function reconcileBalancesByCurrency(
  sides: OnecReconciliationCurrencySide[],
  syncedAt: string | null,
): OnecReconciliationWithCurrencies {
  const activeCurrenciesByInn = new Map<string, Set<string>>();
  const normalized = sides.map((side) => {
    const currency = normalizeCurrency(side.currency);
    const hasActivity = side.erpInvoiced !== 0 || side.erpPaid !== 0 || side.onecDebt !== 0 || side.onecAdvance !== 0;
    if (hasActivity) {
      const set = activeCurrenciesByInn.get(side.inn) ?? new Set<string>();
      set.add(currency ?? '__none__');
      activeCurrenciesByInn.set(side.inn, set);
    }
    return { ...side, currency };
  });

  const all: OnecReconciliationCurrencyRow[] = normalized.map((side) => {
    const comparableWithOnec = side.currency === 'RUB';
    const erpDebt = kopecks(side.erpInvoiced - side.erpPaid);
    const onecDebt = comparableWithOnec ? side.onecDebt : 0;
    const onecAdvance = comparableWithOnec ? side.onecAdvance : 0;
    const onecBalance = comparableWithOnec ? kopecks(onecDebt + onecAdvance) : 0;
    const difference = comparableWithOnec ? kopecks(erpDebt - onecBalance) : erpDebt;
    const activeSet = activeCurrenciesByInn.get(side.inn);
    const hasOtherCurrencies = (activeSet?.size ?? 0) > 1;
    return {
      ...side,
      onecDebt,
      onecAdvance,
      erpDebt,
      onecBalance,
      difference,
      comparableWithOnec,
      hasOtherCurrencies,
    };
  });

  const rows = all
    .filter((row) => Math.abs(row.difference) >= (row.comparableWithOnec ? RECONCILIATION_TOLERANCE : FOREIGN_TOLERANCE))
    .sort((a, b) =>
      Math.abs(b.difference) - Math.abs(a.difference)
      || a.inn.localeCompare(b.inn)
      || currencyRank(a.currency) - currencyRank(b.currency)
      || (a.currency ?? '').localeCompare(b.currency ?? ''),
    );

  const allInns = new Set(all.map((row) => row.inn));
  const mismatchedInns = new Set(rows.map((row) => row.inn));
  const rubRows = all.filter((row) => row.comparableWithOnec);
  const sum = (list: readonly OnecReconciliationCurrencyRow[], pick: (row: OnecReconciliationCurrencyRow) => number) =>
    kopecks(list.reduce((total, row) => total + pick(row), 0));

  const totals = {
    erpDebt: sum(rubRows, (row) => row.erpDebt),
    onecBalance: sum(rubRows, (row) => row.onecBalance),
    difference: sum(rubRows, (row) => row.difference),
  };

  const byCurrency = new Map<string | null, OnecReconciliationCurrencyRow[]>();
  for (const row of all) {
    const list = byCurrency.get(row.currency) ?? [];
    list.push(row);
    byCurrency.set(row.currency, list);
  }
  const totalsByCurrency: OnecReconciliationCurrencyTotal[] = [...byCurrency.entries()]
    .sort(([a], [b]) => currencyRank(a) - currencyRank(b) || (a ?? '').localeCompare(b ?? ''))
    .map(([currency, list]) => {
      if (currency === 'RUB') {
        return {
          currency: 'RUB',
          erpDebt: sum(list, (r) => r.erpDebt),
          onecBalance: sum(list, (r) => r.onecBalance),
          difference: sum(list, (r) => r.difference),
        };
      }
      return {
        currency,
        erpDebt: sum(list, (r) => r.erpDebt),
        onecBalance: null,
        difference: null,
      };
    });

  return {
    syncedAt,
    rows,
    matched: allInns.size - mismatchedInns.size,
    totals,
    totalsByCurrency,
  };
}

/** Остатки по ссылке на контрагента 1С → по ИНН. Контрагент без ИНН не сверяется. */
export function balancesByInn(rows: OnecCustomerBalance[], innByParty: ReadonlyMap<string, string>): PartyBalance[] {
  const byInn = new Map<string, PartyBalance>();
  for (const row of rows) {
    const inn = innByParty.get(row.partyRef);
    if (!inn) continue;
    const item = byInn.get(inn) ?? { inn, debt: 0, advance: 0 };
    byInn.set(inn, row.kind === 'debt' ? { ...item, debt: item.debt + row.amount } : { ...item, advance: item.advance + row.amount });
  }
  return [...byInn.values()];
}

/** Заменить снимок остатков источника целиком (вызывать в транзакции синхронизации). */
export async function saveOnecBalances(db: Db, acc: number, sourceKey: string, balances: PartyBalance[], syncedAt: string): Promise<void> {
  await db.query('DELETE FROM onec_party_balances WHERE account_id=$1 AND source_key=$2', [acc, sourceKey]);
  for (let start = 0; start < balances.length; start += 500) {
    await db.query(
      `INSERT INTO onec_party_balances (account_id, source_key, inn, debt, advance, synced_at)
       SELECT $1, $2, x.inn, x.debt, x.advance, $4 FROM jsonb_to_recordset($3::jsonb) AS x(inn text, debt numeric, advance numeric)`,
      [acc, sourceKey, JSON.stringify(balances.slice(start, start + 500)), syncedAt]);
  }
}

/**
 * Сверка по всем ИНН, что есть в документах 1С или в остатках источника.
 * Права (администратор) и источник проверяет маршрут.
 */
export async function onecReconciliation(acc: number, sourceKey: string): Promise<OnecReconciliationWithCurrencies> {
  const rows = (await pool.query(
    `WITH erp AS (
       SELECT payload->>'counterpartyInn' AS inn,
              NULLIF(UPPER(BTRIM(currency)), '') AS currency,
              SUM(amount) FILTER (WHERE kind = 'invoice' AND NOT (state = ANY($3::text[]))) AS invoiced,
              SUM(amount) FILTER (WHERE kind = 'payment') AS paid
         FROM document_workflow_external_documents
        WHERE account_id = $1 AND provider = 'onec' AND source_key = $2 AND state <> 'not_in_latest_sync'
          AND kind IN ('invoice', 'payment') AND COALESCE(payload->>'counterpartyInn', '') <> ''
        GROUP BY 1, 2),
     onec AS (SELECT inn, debt, advance, synced_at FROM onec_party_balances WHERE account_id = $1 AND source_key = $2),
     party AS (
       SELECT DISTINCT ON (r.data->>'inn') r.data->>'inn' AS inn, r.id, r.title
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'counterparty'
        WHERE r.account_id = $1 AND r.deleted_at IS NULL AND COALESCE(r.data->>'inn', '') <> ''
        ORDER BY r.data->>'inn', r.id)
     SELECT COALESCE(e.inn, o.inn) AS inn, p.id AS party_id, p.title,
            CASE WHEN e.inn IS NOT NULL THEN e.currency ELSE 'RUB' END AS currency,
            COALESCE(e.invoiced, 0) AS invoiced, COALESCE(e.paid, 0) AS paid,
            COALESCE(o.debt, 0) AS debt, COALESCE(o.advance, 0) AS advance,
            (SELECT max(synced_at) FROM onec) AS synced_at
       FROM erp e FULL JOIN onec o ON o.inn = e.inn AND e.currency = 'RUB'
       LEFT JOIN party p ON p.inn = COALESCE(e.inn, o.inn)`,
    [acc, sourceKey, UNISSUED_INVOICE_STATES],
  )).rows as Array<{
    inn: string; party_id: number | null; title: string | null; currency: string | null;
    invoiced: string; paid: string; debt: string; advance: string; synced_at: Date | null;
  }>;
  const sides: OnecReconciliationCurrencySide[] = rows.map(row => ({
    inn: row.inn,
    partyId: row.party_id == null ? null : Number(row.party_id),
    title: row.title,
    currency: row.currency,
    erpInvoiced: Number(row.invoiced),
    erpPaid: Number(row.paid),
    onecDebt: Number(row.debt),
    onecAdvance: Number(row.advance),
  }));
  const syncedAt = rows.find(row => row.synced_at)?.synced_at;
  return reconcileBalancesByCurrency(sides, syncedAt ? new Date(syncedAt).toISOString() : null);
}
