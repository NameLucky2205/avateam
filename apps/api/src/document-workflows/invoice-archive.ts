import { pool } from '../db.js';
import type { Viewer } from '../records.js';
import { workflowHome } from './home.js';
import { pickArchivable, summarize, type ArchiveSummary } from './invoice-archive-rule.js';

export interface ArchiveResult extends ArchiveSummary { applied: boolean; archived: number }

/**
 * Убрать в архив неоплаченные счета, выставленные до before. Отбор — по той же
 * выдаче, что видит администратор во входном экране: оплата там уже разнесена
 * по договорам, так что «неоплачен» значит то же, что на экране. Уже архивные
 * в выдачу не попадают — повторный вызов ничего не меняет.
 * apply=false — только посчитать (предпросмотр).
 */
export async function archiveUnpaidInvoices(viewer: Viewer, before: string, apply: boolean, reason: string): Promise<ArchiveResult> {
  const home = await workflowHome(viewer, 'all');
  const candidates = pickArchivable(home.invoices, before);
  const summary = summarize(candidates);
  if (!apply || !candidates.length) return { ...summary, applied: false, archived: 0 };
  const { rowCount } = await pool.query(`UPDATE document_workflow_external_documents
      SET archived_at=now(), archived_by=$2, archive_reason=$3
    WHERE id=ANY($1::bigint[]) AND kind='invoice' AND archived_at IS NULL`,
  [candidates.map(item => item.id), viewer.userId, reason]);
  return { ...summary, applied: true, archived: rowCount ?? 0 };
}

/** Ссылки 1С (Ref_Key в нижнем регистре) архивных счетов — для платёжного календаря, который читает 1С напрямую. */
export async function archivedOnecInvoiceRefs(accountId: number): Promise<Set<string>> {
  const { rows } = await pool.query(`SELECT lower(external_id) AS ref FROM document_workflow_external_documents
    WHERE account_id=$1 AND provider='onec' AND kind='invoice' AND archived_at IS NOT NULL`, [accountId]);
  return new Set(rows.map(row => String(row.ref)));
}
