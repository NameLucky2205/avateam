import type { WorkflowOnecContract, WorkflowOnecLink } from '@avateam/shared';
import { pool } from '../db.js';

/** Сколько договоров 1С отдаёт окно сделки: свои и свободные договоры клиента. */
const CONTRACT_LIMIT = 100;

export interface LinkColumns { record_id: unknown; manual_record_id: unknown; manual_linked_at: unknown }

/** Ручное решение главнее автоматического; «отвязать» — тоже решение, его синхронизация не отменяет. */
export function linkState(row: LinkColumns): WorkflowOnecLink {
  if (row.manual_linked_at != null) return row.manual_record_id != null ? 'manual' : 'unlinked';
  return row.record_id != null ? 'auto' : 'none';
}

const dateOnly = (value: unknown): string | null => typeof value === 'string' ? value.slice(0, 10) : null;

/**
 * Договоры 1С окна сделки: привязанные к карточкам ids (у сделки — она сама и
 * связанные с ней договоры ERP) и договоры клиента, не привязанные ни к чему, —
 * их можно привязать отсюда. Без видимого клиента свободных договоров нет: они
 * выдали бы его.
 */
export async function onecContractsOf(ids: number[], partyId: number | null): Promise<WorkflowOnecContract[]> {
  const rows = (await pool.query(`SELECT c.id,c.number,to_char(c.issued_at,'YYYY-MM-DD') AS issued_at,c.amount,c.currency,
      CASE WHEN r.id IS NOT NULL THEN c.record_id END AS record_id,
      CASE WHEN c.manual_record_id IS NULL OR r.id IS NOT NULL THEN c.manual_record_id END AS manual_record_id,
      CASE WHEN c.manual_record_id IS NULL OR r.id IS NOT NULL THEN c.manual_linked_at END AS manual_linked_at,
      NULLIF(trim(concat_ws(' ',u.name,u.surname)),'') AS linked_by,
      (SELECT count(*)::int FROM document_workflow_external_documents i
        WHERE i.account_id=c.account_id AND i.provider=c.provider AND i.source_key=c.source_key AND i.kind='invoice'
          AND i.external_contract_id=c.external_id AND i.state<>'not_in_latest_sync') AS invoices
    FROM document_workflow_external_documents c
    LEFT JOIN records r ON r.id=c.record_id AND r.account_id=c.account_id AND r.deleted_at IS NULL
    LEFT JOIN users u ON u.id=c.manual_linked_by
    WHERE c.kind='contract' AND c.state<>'not_in_latest_sync'
      AND (r.id = ANY($1::bigint[]) OR ($2::bigint IS NOT NULL AND c.counterparty_id=$2 AND r.id IS NULL))
    ORDER BY (r.id IS NULL),c.issued_at DESC NULLS LAST,c.id DESC LIMIT ${CONTRACT_LIMIT}`, [ids, partyId])).rows;
  return rows.map(row => ({
    id: Number(row.id), number: row.number ?? '', issuedAt: dateOnly(row.issued_at),
    amount: row.amount == null ? null : Number(row.amount), currency: row.currency ?? null,
    caseId: row.record_id == null ? null : Number(row.record_id), link: linkState(row),
    linkedBy: row.manual_linked_at != null ? row.linked_by ?? null : null,
    linkedAt: row.manual_linked_at != null ? new Date(row.manual_linked_at).toISOString() : null,
    invoices: Number(row.invoices ?? 0),
  }));
}
