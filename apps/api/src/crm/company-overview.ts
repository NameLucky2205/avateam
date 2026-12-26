import { decimalOrNull, isLegacyOnecInvoice } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { getRecord, recordReadScopeSql, type Viewer } from '../records.js';
import { applyFieldViewRules, fieldRuleCache } from '../permissions.js';
import { getContactHistory } from '../contacts.js';
import { workflowHome } from '../document-workflows/home.js';

export async function companyOverview(id: number, viewer: Viewer) {
  const company = await getRecord(id, viewer);
  if (!company || company.objectTypeKey !== 'counterparty') throw Object.assign(new Error('Компания не найдена'), { status: 404 });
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
      open: row.statusActive !== false, dueAt: row.dueAt ? new Date(row.dueAt).toISOString() : null,
      updatedAt: new Date(row.updatedAt).toISOString(), amount: decimalOrNull(data.amount),
      ...(row.objectTypeKey === 'contact' ? { position: typeof data.position === 'string' ? data.position : null, email: typeof data.email === 'string' ? data.email : null } : {}) });
  }
  const [home, history] = await Promise.all([workflowHome(viewer, viewer.role === 'owner' || viewer.role === 'admin' ? 'all' : 'mine'), getContactHistory(id, viewer)]);
  const invoices = home.invoices.filter(invoice => invoice.partyId === id);
  const debt = new Map<string, { currency: string; amount: number; unknown: number; reconcile: number }>();
  for (const invoice of invoices) {
    const currency = invoice.currency ?? 'Не указана';
    const group = debt.get(currency) ?? { currency, amount: 0, unknown: 0, reconcile: 0 };
    if (invoice.amount == null || invoice.paid == null) group.unknown += 1;
    else if (invoice.ownerClosed || isLegacyOnecInvoice(invoice)) group.reconcile += Math.max(0, invoice.amount - invoice.paid - (invoice.writtenOffAmount ?? 0));
    else group.amount += Math.max(0, invoice.amount - invoice.paid - (invoice.writtenOffAmount ?? 0));
    debt.set(currency, group);
  }
  return { company: { id: company.id, title: company.title }, records, invoices, debt: [...debt.values()],
    activity: history.items.slice(0, 20), truncated: rows.length > 1000 || Object.values(home.truncated).some(value => value > 0),
    scopeNote: viewer.role === 'member' ? 'Показаны доступные вам записи и счета по вашим сделкам.' : 'Показаны доступные записи компании; счета и оплаты — по данным 1С.' };
}
