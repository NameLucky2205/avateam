/**
 * Сальдо расчётов с клиентами из 1С и сверка с долгом ERP (0136).
 *
 * Синхронизация сохраняет остатки регистра «Расчёты с покупателями» по ИНН;
 * окно «Сверка с 1С» сравнивает их с «выставлено минус оплачено» по документам
 * 1С в ERP. Сверка только показывает — ни ERP, ни 1С не меняет.
 */
import {
  UNISSUED_INVOICE_STATES, reconcileBalances, type OnecReconciliation, type OnecReconciliationSide,
} from '@avateam/shared';
import type { Db } from '../db.js';
import { pool } from '../db.js';
import type { OnecCustomerBalance } from './onec.js';

export interface PartyBalance { inn: string; debt: number; advance: number }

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
export async function onecReconciliation(acc: number, sourceKey: string): Promise<OnecReconciliation> {
  const rows = (await pool.query(
    `WITH erp AS (
       SELECT payload->>'counterpartyInn' AS inn,
              SUM(amount) FILTER (WHERE kind = 'invoice' AND NOT (state = ANY($3::text[]))) AS invoiced,
              SUM(amount) FILTER (WHERE kind = 'payment') AS paid
         FROM document_workflow_external_documents
        WHERE account_id = $1 AND provider = 'onec' AND source_key = $2 AND state <> 'not_in_latest_sync'
          AND kind IN ('invoice', 'payment') AND COALESCE(payload->>'counterpartyInn', '') <> ''
        GROUP BY 1),
     onec AS (SELECT inn, debt, advance, synced_at FROM onec_party_balances WHERE account_id = $1 AND source_key = $2),
     party AS (
       SELECT DISTINCT ON (r.data->>'inn') r.data->>'inn' AS inn, r.id, r.title
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'counterparty'
        WHERE r.account_id = $1 AND r.deleted_at IS NULL AND COALESCE(r.data->>'inn', '') <> ''
        ORDER BY r.data->>'inn', r.id)
     SELECT COALESCE(e.inn, o.inn) AS inn, p.id AS party_id, p.title,
            COALESCE(e.invoiced, 0) AS invoiced, COALESCE(e.paid, 0) AS paid,
            COALESCE(o.debt, 0) AS debt, COALESCE(o.advance, 0) AS advance,
            (SELECT max(synced_at) FROM onec) AS synced_at
       FROM erp e FULL JOIN onec o ON o.inn = e.inn
       LEFT JOIN party p ON p.inn = COALESCE(e.inn, o.inn)`,
    [acc, sourceKey, UNISSUED_INVOICE_STATES]
  )).rows as Array<{ inn: string; party_id: number | null; title: string | null; invoiced: string; paid: string; debt: string; advance: string; synced_at: Date | null }>;
  const sides: OnecReconciliationSide[] = rows.map(row => ({
    inn: row.inn, partyId: row.party_id == null ? null : Number(row.party_id), title: row.title,
    erpInvoiced: Number(row.invoiced), erpPaid: Number(row.paid), onecDebt: Number(row.debt), onecAdvance: Number(row.advance),
  }));
  const syncedAt = rows.find(row => row.synced_at)?.synced_at;
  return reconcileBalances(sides, syncedAt ? new Date(syncedAt).toISOString() : null);
}
