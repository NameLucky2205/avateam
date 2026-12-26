import { contractDates, contractDayAt, type ContractDateReview } from '@avateam/shared';
import { pool, bypassQuery, runWithAccount, tx } from '../db.js';
import { accountTimezone } from '../metamodel.js';
import { setStatusInTransaction } from '../records.js';
import { notifyMany } from '../notifications.js';
import { dealStagnationDays } from './deal-rules.js';
import { log } from '../logger.js';
const lg = log('crm-lifecycle');
const DAY = 86_400_000;
export { contractDates };
export function contractLifecycleTarget(status: string, dates: { start: string | null; end: string | null; review?: ContractDateReview | null }, today: string): 'active' | 'expired' | null {
  if (dates.review || !['active', 'signed', 'expired'].includes(status)) return null;
  if (dates.end && dates.end < today) return status === 'expired' ? null : 'expired';
  if ((status === 'signed' || status === 'expired') && dates.start && dates.start <= today && dates.end && dates.end >= today) return 'active';
  return null;
}
export function renewalWindow(days: number): 30 | 14 | 7 | null { return days < 0 || days > 30 ? null : days <= 7 ? 7 : days <= 14 ? 14 : 30; }

/**
 * Безопасный дефолт жизненного цикла договора:
 * если указан срок окончания (end / validUntil / due_at), auto_lifecycle включён по умолчанию
 * и отключается только при явном data.auto_lifecycle === false.
 */
export function isContractAutoLifecycleEnabled(
  data: Record<string, unknown> | null | undefined,
  dueAt: unknown,
  startAt: unknown,
  timezone: string,
): boolean {
  const obj = data && typeof data === 'object' ? data : {};
  if (obj.auto_lifecycle === false) return false;
  if (obj.auto_lifecycle === true) return true;
  const effectiveData = obj.end == null && obj.validUntil != null ? { ...obj, end: obj.validUntil } : obj;
  const dates = contractDates(effectiveData, dueAt, startAt, timezone);
  return dates.end != null;
}

async function lifecycleForAccount(acc: number): Promise<void> {
  const timezone = await accountTimezone();
  const today = contractDayAt(new Date(), timezone)!;
  const rows = (await pool.query(`SELECT r.id,r.title,r.data,r.due_at,r.start_at,r.status_since,r.status_id,r.updated_at::text AS revision,
      s.key AS status_key,s.active,ot.key AS type_key
    FROM records r JOIN object_types ot ON ot.id=r.object_type_id LEFT JOIN statuses s ON s.id=r.status_id
    WHERE r.account_id=$1 AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
      AND (ot.key='contract' AND s.key IN ('active','signed','expired') OR ot.key='deal' AND COALESCE(s.active,true) AND COALESCE(s.outcome,'') NOT IN ('won','lost'))`, [acc])).rows;
  const checkRow = async (row: (typeof rows)[number]): Promise<void> => {
    let eventKey: string | null = null; let text = ''; let target: string | null = null;
    if (row.type_key === 'contract') {
      const dataObj = (row.data && typeof row.data === 'object' ? row.data : {}) as Record<string, unknown>;
      if (!isContractAutoLifecycleEnabled(dataObj, row.due_at, row.start_at, timezone)) return;
      const effectiveData = dataObj.end == null && dataObj.validUntil != null ? { ...dataObj, end: dataObj.validUntil } : dataObj;
      const dates = contractDates(effectiveData, row.due_at, row.start_at, timezone);
      target = contractLifecycleTarget(row.status_key, dates, today);
      if (!dates.review && dates.end && row.status_key !== 'expired') {
        const days = Math.round((Date.parse(`${dates.end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
        const window = renewalWindow(days);
        if (window != null) { eventKey = `renewal:${dates.end}:${window}`; text = 'Проверьте, требуется ли продление договора.'; }
      }
    } else {
      const raw = Number(row.data.stagnation_days ?? 14);
      const threshold = Number.isFinite(raw) && raw >= 0 && raw <= 365 ? raw : 14;
      if (!threshold || !row.status_since) return;
      const days = dealStagnationDays(row.status_since);
      if (days >= threshold) { eventKey = `stagnation:${new Date(row.status_since).toISOString()}`; text = `Сделка «${row.title}» находится на этапе ${days} дн. Проверьте следующее действие.`; }
    }
    if (!target && !eventKey) return;
    await tx(async client => {
      // Блокировка записи сериализует смену срока/этапа с обработкой воркера.
      const current = (await client.query(`SELECT status_since,status_id,due_at,start_at,data,author_id,updated_at::text AS revision
        FROM records WHERE id=$1 AND account_id=$2 AND deleted_at IS NULL AND delete_requested_at IS NULL FOR UPDATE`, [row.id, acc])).rows[0];
      if (!current || current.revision !== row.revision || current.status_id !== row.status_id
        || JSON.stringify(current.data) !== JSON.stringify(row.data)
        || ['status_since', 'due_at', 'start_at'].some(field => JSON.stringify(current[field]) !== JSON.stringify(row[field]))) return;
      if (target) await setStatusInTransaction(client, row.id, target, null, { system: true });
      if (eventKey) {
        const inserted = await client.query(`INSERT INTO crm_lifecycle_events(account_id,record_id,event_key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING record_id`, [acc, row.id, eventKey]);
        if (inserted.rowCount) {
          const assigned = (await client.query("SELECT user_id FROM record_assignees WHERE record_id=$1 AND role='assignee'", [row.id])).rows;
          const recipients = [...new Set<number>([...assigned.map(r => r.user_id), current.author_id].filter(id => id != null))];
          await notifyMany(acc, recipients, row.type_key === 'contract' ? 'contract_renewal' : 'deal_stagnation', text, row.id, client);
        }
      }
    });
  };
  for (const row of rows) {
    try { await checkRow(row); }
    catch (error) {
      // Транзакция карточки откатилась вместе с ключом уведомления. Следующий обход повторит её.
      lg.error({ accountId: acc, recordId: row.id, err: error }, 'Не удалось обработать карточку CRM, повтор при следующей проверке');
    }
  }
}

/** Межаккаунтный опрос — только списка аккаунтов; обработка под обычным RLS. */
export async function tickCrmLifecycle(): Promise<void> {
  const accounts = (await bypassQuery<{ id: number }>('SELECT id FROM accounts ORDER BY id')).rows;
  for (const account of accounts) {
    try { await runWithAccount(account.id, () => lifecycleForAccount(account.id)); }
    catch (error) { lg.error({ accountId: account.id, err: error }, 'Не удалось проверить сроки договоров и застой сделок'); }
  }
}
