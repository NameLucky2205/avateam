import { t, UNISSUED_INVOICE_STATES, type WorkflowHomeInvoice } from '@avateam/shared';
import { writtenOffByInvoice } from '../crm/collection-store.js';
import { pool } from '../db.js';
import { hiddenProjectRecordIds } from '../dev/project-access.js';
import { accountId as resolveAccountId } from '../metamodel.js';
import { hasPermissionRole } from '../permission-context.js';
import { recordReadScopeSql, withRecordActor, type Viewer } from '../records/scope.js';
import { dateOnly, withInvoiceDue } from './invoice-due.js';
import { pickArchivable, summarize, type ArchiveSummary } from './invoice-archive-rule.js';
import { money, paidByInvoice, workflowError } from './model.js';

export interface ArchiveResult extends ArchiveSummary { applied: boolean; archived: number }

/** Размер пачки UPDATE при архивировании счетов, чтобы не держать длинную блокировку одной транзакцией. */
export const ARCHIVE_UPDATE_CHUNK = 500;

/** Один одновременный расчёт/архивация на аккаунт: защита от дублирующей нагрузки и гонок. */
const runningAccounts = new Set<number>();

async function archivableInvoiceRows(viewer: Viewer, before: string, acc: number) {
  const hiddenIds = await hiddenProjectRecordIds(viewer.userId);
  const readScope = { hiddenIds };
  const params: unknown[] = [acc, before, UNISSUED_INVOICE_STATES];
  const caseScope = recordReadScopeSql(viewer, params, readScope);
  const partyScope = recordReadScopeSql(viewer, params, readScope);
  const orphanPermission = hasPermissionRole()
    ? 'd.counterparty_id IS NOT NULL AND r.id IS NOT NULL'
    : '(d.counterparty_id IS NULL OR r.id IS NOT NULL)';
  const cols = `d.id,d.account_id,d.provider,d.record_id,d.counterparty_id,d.source_key,d.external_contract_id,
    d.state,to_char(d.issued_at,'YYYY-MM-DD') AS issued_at,to_char(d.due_at,'YYYY-MM-DD') AS due_at,
    d.amount,d.paid_amount,d.currency`;
  const baseWhere = `d.account_id=$1 AND d.kind='invoice' AND d.archived_at IS NULL
    AND d.issued_at IS NOT NULL AND d.issued_at < $2::date
    AND NOT (d.state = ANY($3::text[]))
    AND (d.amount IS NULL OR d.paid_amount IS NULL OR d.paid_amount < d.amount)`;
  return (await pool.query(`SELECT * FROM (
      SELECT ${cols}
      FROM document_workflow_external_documents d
      JOIN records r ON r.id=d.record_id AND r.account_id=d.account_id AND r.deleted_at IS NULL
      JOIN object_types ot ON ot.id=r.object_type_id AND ot.key IN ('deal','contract')
      WHERE ${baseWhere} AND d.record_id IS NOT NULL ${caseScope}
      UNION ALL
      SELECT ${cols}
      FROM document_workflow_external_documents d
      LEFT JOIN records r ON r.id=d.counterparty_id AND r.account_id=d.account_id AND r.deleted_at IS NULL ${partyScope}
      WHERE ${baseWhere} AND d.record_id IS NULL AND ${orphanPermission}
    ) p
    ORDER BY p.id`, params)).rows;
}

/**
 * Убрать в архив неоплаченные счета, выставленные до before. Отбор — лёгкой
 * проекцией только по кандидатам-счетам в области видимости зрителя (без загрузки
 * карточек, контрагентов/DaData, этапов, исполнителей и договоров 1С): оплата
 * разносится через paidByInvoice по договорам кандидатов, так что «неоплачен»
 * значит то же, что на экране. Уже архивные в выборку не попадают — повторный
 * вызов ничего не меняет. apply=false — только посчитать (предпросмотр).
 */
export async function archiveUnpaidInvoices(
  viewer: Viewer,
  before: string,
  apply: boolean,
  reason: string,
  signal?: AbortSignal,
): Promise<ArchiveResult> {
  signal?.throwIfAborted();
  if (viewer.role !== 'owner' && viewer.role !== 'admin') {
    workflowError('Общий обзор доступен администратору', 403);
  }
  return withRecordActor(viewer.userId, async () => {
    signal?.throwIfAborted();
    const acc = await resolveAccountId();
    if (runningAccounts.has(acc)) {
      workflowError(t('Архивирование счетов уже выполняется'), 409);
    }
    runningAccounts.add(acc);
    try {
      const rawRows = await archivableInvoiceRows(viewer, before, acc);
      signal?.throwIfAborted();
      if (!rawRows.length) return { count: 0, rest: 0, unknown: 0, byYear: {}, applied: false, archived: 0 };

      const rows = await withInvoiceDue(rawRows);
      signal?.throwIfAborted();
      const [writtenOff, paidOf] = await Promise.all([
        writtenOffByInvoice(rows.map(row => Number(row.id))),
        paidByInvoice(rows),
      ]);
      signal?.throwIfAborted();

      const invoices: WorkflowHomeInvoice[] = rows.map(row => ({
        id: Number(row.id),
        number: '',
        issuedAt: dateOnly(row.issued_at),
        dueAt: row.due_at,
        amount: money(row.amount),
        paid: paidOf.get(Number(row.id)) ?? null,
        writtenOffAmount: writtenOff.get(Number(row.id)) ?? 0,
        currency: row.currency ?? null,
        partyId: row.counterparty_id == null ? null : Number(row.counterparty_id),
        caseId: row.record_id == null ? null : Number(row.record_id),
        onecContract: null,
      }));
      const candidates = pickArchivable(invoices, before);
      const summary = summarize(candidates);
      if (!apply || !candidates.length) return { ...summary, applied: false, archived: 0 };

      let archived = 0;
      const ids = candidates.map(item => item.id);
      for (let offset = 0; offset < ids.length; offset += ARCHIVE_UPDATE_CHUNK) {
        signal?.throwIfAborted();
        const chunk = ids.slice(offset, offset + ARCHIVE_UPDATE_CHUNK);
        const { rowCount } = await pool.query(`UPDATE document_workflow_external_documents
            SET archived_at=now(), archived_by=$2, archive_reason=$3
          WHERE account_id=$4 AND id=ANY($1::bigint[]) AND kind='invoice' AND archived_at IS NULL`,
        [chunk, viewer.userId, reason, acc]);
        archived += rowCount ?? 0;
      }
      return { ...summary, applied: true, archived };
    } finally {
      runningAccounts.delete(acc);
    }
  });
}

/** Ссылки 1С (Ref_Key в нижнем регистре) архивных счетов — для платёжного календаря, который читает 1С напрямую. */
export async function archivedOnecInvoiceRefs(accountId: number): Promise<Set<string>> {
  const { rows } = await pool.query(`SELECT lower(external_id) AS ref FROM document_workflow_external_documents
    WHERE account_id=$1 AND provider='onec' AND kind='invoice' AND archived_at IS NOT NULL`, [accountId]);
  return new Set(rows.map(row => String(row.ref)));
}
