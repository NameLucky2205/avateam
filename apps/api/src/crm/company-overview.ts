import { decimalOrNull, isLegacyOnecInvoice, remainingReceivable, t } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { getRecord, recordReadScopeSql, type Viewer } from '../records.js';
import { applyFieldViewRules, fieldRuleCache } from '../permissions.js';
import { getContactHistory } from '../contacts.js';
import { workflowHome } from '../document-workflows/home.js';

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Сохраняем календарную дату YYYY-MM-DD без перевода в полночь UTC (#555). */
function serializeOverviewDate(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (DATE_ONLY_RE.test(trimmed)) return trimmed;
  }
  const parsed = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export async function companyOverview(id: number, viewer: Viewer) {
  const company = await getRecord(id, viewer);
  if (!company || company.objectTypeKey !== 'counterparty') throw Object.assign(new Error(t('Компания не найдена')), { status: 404 });
  const params: unknown[] = [await accountId(), id, 1001];
  const scope = recordReadScopeSql(viewer, params);
  const rows = (await pool.query(`SELECT r.id,r.title,ot.key AS "objectTypeKey",r.object_type_id AS "objectTypeId",r.data,
      s.name AS "statusName",s.active AS "statusActive",r.due_at AS "dueAt",r.updated_at AS "updatedAt"
    FROM records r JOIN object_types ot ON ot.id=r.object_type_id LEFT JOIN statuses s ON s.id=r.status_id
    WHERE r.account_id=$1 AND r.id<>$2 AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
      AND (r.counterparty_id=$2 OR r.parent_id=$2 OR r.id IN (
        SELECT CASE WHEN l.from_id=$2 THEN l.to_id ELSE l.from_id END FROM record_links l WHERE l.from_id=$2 OR l.to_id=$2)) ${scope}
    ORDER BY r.updated_at DESC,r.id DESC LIMIT $3`, params)).rows;
  const rulesOf = fieldRuleCache(viewer.role);
  const records = [];
  for (const row of rows.slice(0, 1000)) {
    const data = applyFieldViewRules(await rulesOf(row.objectTypeId), row.data);
    records.push({ id: Number(row.id), title: String(row.title ?? ''), objectTypeKey: String(row.objectTypeKey), statusName: row.statusName as string | null,
      open: row.statusActive !== false, dueAt: serializeOverviewDate(row.dueAt),
      updatedAt: serializeOverviewDate(row.updatedAt) ?? new Date(row.updatedAt).toISOString(), amount: decimalOrNull(data.amount),
      ...(row.objectTypeKey === 'contact' ? { position: typeof data.position === 'string' ? data.position : null, email: typeof data.email === 'string' ? data.email : null } : {}) });
  }
  const [home, history] = await Promise.all([workflowHome(viewer, viewer.role === 'owner' || viewer.role === 'admin' ? 'all' : 'mine'), getContactHistory(id, viewer)]);
  const invoices = home.invoices.filter(invoice => invoice.partyId === id);
  const debt = new Map<string, { currency: string; amountKopecks: number; unknown: number; reconcileKopecks: number }>();
  for (const invoice of invoices) {
    const currency = invoice.currency ?? t('Не указана');
    const group = debt.get(currency) ?? { currency, amountKopecks: 0, unknown: 0, reconcileKopecks: 0 };
    const rest = remainingReceivable(invoice.amount, invoice.paid, invoice.writtenOffAmount);
    if (rest == null) group.unknown += 1;
    else if (invoice.ownerClosed || isLegacyOnecInvoice(invoice)) group.reconcileKopecks += Math.round(rest * 100);
    else group.amountKopecks += Math.round(rest * 100);
    debt.set(currency, group);
  }
  const debtList = [...debt.values()].map(({ currency, amountKopecks, unknown, reconcileKopecks }) => ({
    currency,
    amount: Math.round(amountKopecks) / 100,
    unknown,
    reconcile: Math.round(reconcileKopecks) / 100,
  }));
  return { company: { id: company.id, title: company.title }, records, invoices, debt: debtList,
    activity: history.items.slice(0, 20), truncated: rows.length > 1000 || home.invoices.length >= 4000 || Object.values(home.truncated).some(value => value > 0),
    scopeNote: viewer.role === 'member'
      ? t('Показаны доступные вам записи и счета по вашим сделкам.')
      : t('Показаны доступные записи компании; счета и оплаты — по данным 1С.') };
}
