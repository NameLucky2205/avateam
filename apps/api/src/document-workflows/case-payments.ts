import { GONE_INVOICE_STATES, UNISSUED_INVOICE_STATES } from '@avateam/shared';
import { pool } from '../db.js';

interface ReceiptRow {
  record_id: number;
  total: string;
  count: number;
  currencies: string[];
  other_owners: Array<number | null> | null;
}

export interface CasePayments {
  count: number;
  currencies: string[];
  /** База для расчёта аванса. Если часть оплаты могла уйти за пределы карточки, остаток неизвестен. */
  received: number | null;
}

/**
 * Один запрос для списка и окна сделки. Платёж может закрыть счёт без карточки
 * ERP или счёт соседнего договора. В первом случае вычитать только свои счета
 * нельзя. Во втором это допустимо, если оба договора входят в одну сделку.
 * Суммы группируем отдельно, чтобы число счетов не умножало поступление.
 */
export async function paymentsForCases(ids: number[]) {
  const rows = ids.length ? (await pool.query<ReceiptRow>(`WITH lines AS MATERIALIZED (
      SELECT p.record_id,p.account_id,p.provider,p.source_key,p.external_contract_id,p.amount,p.currency,
        i.id AS linked_id,i.record_id AS owner_id
      FROM document_workflow_external_documents p
      LEFT JOIN document_workflow_external_documents i ON i.account_id=p.account_id AND i.provider=p.provider
        AND i.source_key=p.source_key AND i.kind='invoice' AND i.external_id=p.payload->>'invoiceRef'
        AND NOT (i.state = ANY($2::text[]))
      WHERE p.record_id=ANY($1::bigint[]) AND p.kind='payment' AND p.state<>'not_in_latest_sync'),
    targets AS (
      SELECT record_id,owner_id FROM lines
      WHERE linked_id IS NOT NULL AND amount<>0 AND owner_id IS DISTINCT FROM record_id
      UNION
      SELECT p.record_id,i.record_id FROM (
        SELECT DISTINCT record_id,account_id,provider,source_key,external_contract_id FROM lines
        WHERE linked_id IS NULL AND amount<>0 AND external_contract_id IS NOT NULL) p
      JOIN document_workflow_external_documents i ON i.account_id=p.account_id AND i.provider=p.provider
        AND i.source_key=p.source_key AND i.external_contract_id=p.external_contract_id
        AND i.kind='invoice' AND NOT (i.state = ANY($3::text[]))
        AND (i.amount IS NULL OR COALESCE(i.paid_amount,0)<i.amount)
        AND i.record_id IS DISTINCT FROM p.record_id),
    totals AS (
      SELECT record_id,COALESCE(SUM(amount),0) AS total,COUNT(*)::int AS count,
        array_agg(DISTINCT COALESCE(currency,'?')) AS currencies FROM lines GROUP BY record_id)
    SELECT totals.*,t.other_owners FROM totals LEFT JOIN (
      SELECT record_id,array_agg(owner_id) AS other_owners FROM targets GROUP BY record_id) t USING(record_id)`,
  [ids, GONE_INVOICE_STATES, UNISSUED_INVOICE_STATES])).rows : [];
  const byRecord = new Map(rows.map(row => [Number(row.record_id), row]));
  return (caseIds: number[]): CasePayments => {
    const included = new Set(caseIds);
    const receipts = [...included].map(id => byRecord.get(id)).filter(row => row != null);
    const complete = receipts.every(row => !row.other_owners?.some(id => id == null || !included.has(Number(id))));
    return {
      count: receipts.reduce((sum, row) => sum + row.count, 0),
      currencies: [...new Set(receipts.flatMap(row => row.currencies))],
      received: complete && receipts.length ? receipts.reduce((sum, row) => sum + Number(row.total), 0) : null,
    };
  };
}
