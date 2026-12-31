import { createHash } from 'node:crypto';
import { i18n, t } from '@avateam/shared';
import { pool, tx, type Db } from './db.js';
import { accountId } from './metamodel.js';
import { recordReadScopeSql, rightsOfViewer, type Viewer } from './records.js';
import { auditPermissionChange } from './permission-context.js';
import { listPossibleDuplicates } from './crm/duplicates.js';
import { assigneeChangeText } from './record-roles.js';
import { assertTaskDeadlines } from './records/subtask-deadlines.js';

export const QUALITY_CHECKS = {
  missing_assignee: { label: i18n('Задачи без исполнителя'), condition: "ot.key='task' AND NOT COALESCE((r.data->>'_dev')::text='true',false) AND NOT EXISTS(SELECT 1 FROM record_assignees ra WHERE ra.record_id=r.id AND ra.role IN ('assignee','participant'))", fix: 'assignee' },
  missing_due: { label: i18n('Задачи без срока'), condition: "ot.key='task' AND NOT COALESCE((r.data->>'_dev')::text='true',false) AND r.due_at IS NULL", fix: 'due' },
  missing_counterparty: { label: i18n('Сделки и договоры без контрагента'), condition: "ot.key IN ('deal','contract') AND r.counterparty_id IS NULL", fix: null },
  deleted_counterparty: { label: i18n('Связь с контрагентом в корзине'), condition: "r.counterparty_id IS NOT NULL AND EXISTS(SELECT 1 FROM records cp WHERE cp.id=r.counterparty_id AND cp.account_id=r.account_id AND cp.deleted_at IS NOT NULL)", fix: 'unlink' },
  empty_title: { label: i18n('Записи без названия'), condition: "btrim(r.title)=''", fix: null },
} as const;
export type QualityCheck = keyof typeof QUALITY_CHECKS;
export interface QualityRecord { id: number; title: string; objectTypeKey: string; objectTypeName: string; updatedAt: Date }
export interface QualityFix { assigneeId?: number; dueAt?: string }
const fail = (status: number, text: string): Error => Object.assign(new Error(text), { status });

function queryParts(viewer: Viewer, account: number, check: QualityCheck, ids?: readonly number[]): { where: string; params: unknown[] } {
  const params: unknown[] = [account];
  let where = 'r.account_id=$1 AND r.deleted_at IS NULL AND (' + QUALITY_CHECKS[check].condition + ')' + recordReadScopeSql(viewer, params);
  if (ids) { params.push(ids); where += ' AND r.id=ANY($' + params.length + '::bigint[])'; }
  return { where, params };
}

export async function qualitySummary(viewer: Viewer): Promise<unknown> {
  const account = await accountId();
  const checks = [];
  for (const [key, check] of Object.entries(QUALITY_CHECKS)) {
    const { where, params } = queryParts(viewer, account, key as QualityCheck);
    const count = Number((await pool.query('SELECT count(*)::int AS count FROM records r JOIN object_types ot ON ot.id=r.object_type_id WHERE ' + where, params)).rows[0]?.count ?? 0);
    checks.push({ key, label: t(check.label), count, fix: check.fix });
  }
  const duplicates = await listPossibleDuplicates(viewer);
  return { checks, duplicates: { groups: duplicates.groups.length, checked: duplicates.checked, truncated: duplicates.truncated } };
}

export async function qualityRecords(viewer: Viewer, check: QualityCheck, offset: number): Promise<QualityRecord[]> {
  const { where, params } = queryParts(viewer, await accountId(), check);
  params.push(offset);
  return (await pool.query<QualityRecord>('SELECT r.id,r.title,ot.key AS "objectTypeKey",ot.name AS "objectTypeName",r.updated_at AS "updatedAt" FROM records r JOIN object_types ot ON ot.id=r.object_type_id WHERE '
    + where + ' ORDER BY r.id LIMIT 200 OFFSET $' + params.length, params)).rows;
}

export function qualityFingerprint(viewerId: number, check: QualityCheck, fix: QualityFix, rows: readonly QualityRecord[]): string {
  return createHash('sha256').update(JSON.stringify({ viewerId, check, fix, rows: rows.map((row) => ({ id: row.id, updatedAt: row.updatedAt })).sort((a, b) => a.id - b.id) })).digest('hex');
}

async function validateFix(check: QualityCheck, fix: QualityFix, account: number, db: Db = pool): Promise<void> {
  const mode = QUALITY_CHECKS[check].fix;
  if (!mode) throw fail(400, t('Для этой проверки исправление выполняется в карточке записи'));
  if (mode === 'due' && !fix.dueAt) throw fail(400, t('Укажите срок'));
  if (mode === 'assignee') {
    if (!fix.assigneeId) throw fail(400, t('Выберите исполнителя'));
    const user = (await db.query(`SELECT id FROM users WHERE account_id=$1 AND id=$2 AND status='active' AND type='user' AND kind='staff'`, [account, fix.assigneeId])).rows[0];
    if (!user) throw fail(400, t('Исполнитель должен быть активным сотрудником этой организации'));
  }
}

export async function previewQualityFix(viewer: Viewer, check: QualityCheck, ids: number[], fix: QualityFix): Promise<unknown> {
  const account = await accountId();
  await validateFix(check, fix, account);
  const { where, params } = queryParts(viewer, account, check, ids);
  const rows = (await pool.query<QualityRecord>('SELECT r.id,r.title,ot.key AS "objectTypeKey",ot.name AS "objectTypeName",r.updated_at AS "updatedAt" FROM records r JOIN object_types ot ON ot.id=r.object_type_id WHERE ' + where + ' ORDER BY r.id', params)).rows;
  if (rows.length !== ids.length) throw fail(409, t('Часть записей уже изменилась или недоступна. Обновите проверку.'));
  for (const row of rows) { if (!(await rightsOfViewer(row.id, viewer))?.edit) throw fail(403, t('Нет права изменять запись #{v0}', { v0: row.id })); }
  return { records: rows, fingerprint: qualityFingerprint(viewer.userId, check, fix, rows), fix };
}

export async function applyQualityFix(viewer: Viewer, check: QualityCheck, ids: number[], fix: QualityFix, fingerprint: string): Promise<{ changed: number }> {
  const account = await accountId();
  await validateFix(check, fix, account);
  return tx(async (client) => {
    await validateFix(check, fix, account, client);
    const { where, params } = queryParts(viewer, account, check, ids);
    const rows = (await client.query<QualityRecord & { parentId: number | null }>('SELECT r.id,r.parent_id AS "parentId",r.title,ot.key AS "objectTypeKey",ot.name AS "objectTypeName",r.updated_at AS "updatedAt" FROM records r JOIN object_types ot ON ot.id=r.object_type_id WHERE ' + where + ' ORDER BY r.id FOR UPDATE OF r', params)).rows;
    if (rows.length !== ids.length || qualityFingerprint(viewer.userId, check, fix, rows) !== fingerprint) throw fail(409, t('Записи изменились после предпросмотра. Проверьте изменения ещё раз.'));
    for (const row of rows) { if (!(await rightsOfViewer(row.id, viewer))?.edit) throw fail(403, t('Нет права изменять запись #{v0}', { v0: row.id })); }
    if (check === 'missing_due') {
      // Соседние задачи могут поменяться после предпросмотра, даже если
      // сами выбранные записи не менялись. Проверяем весь пакет до записи.
      for (const row of rows) {
        await assertTaskDeadlines(client, account, { dueAt: fix.dueAt }, {
          id: row.id, parentId: row.parentId, dueAt: null,
        });
      }
    }
    const assigneeLabel = check === 'missing_assignee' && fix.assigneeId != null
      ? ((await client.query<{ name: string | null }>('SELECT name FROM users WHERE account_id=$1 AND id=$2', [account, fix.assigneeId])).rows[0]?.name?.trim()
        || `Пользователь ${fix.assigneeId}`)
      : '';
    const dueIso = check === 'missing_due' && fix.dueAt != null
      ? (() => { const d = new Date(String(fix.dueAt)); return Number.isNaN(d.getTime()) ? String(fix.dueAt) : d.toISOString(); })()
      : null;
    for (const row of rows) {
      if (check === 'missing_assignee') {
        const removedAuditor = await client.query(`DELETE FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role='auditor'`, [row.id, fix.assigneeId]);
        if ((removedAuditor.rowCount ?? 0) > 0) {
          await client.query(`INSERT INTO record_actions(record_id,author_id,type,text,payload) VALUES($1,$2,'system',$3,$4::jsonb)`,
            [row.id, viewer.userId, assigneeChangeText('auditor', 'removed', assigneeLabel),
              JSON.stringify({ kind: 'assignee', action: 'removed', userId: fix.assigneeId, role: 'auditor', source: 'data_quality' })]);
        }
        const addedAssignee = await client.query(`INSERT INTO record_assignees(record_id,user_id,role) VALUES($1,$2,'assignee') ON CONFLICT DO NOTHING`, [row.id, fix.assigneeId]);
        if ((addedAssignee.rowCount ?? 0) > 0) {
          await client.query(`INSERT INTO record_actions(record_id,author_id,type,text,payload) VALUES($1,$2,'system',$3,$4::jsonb)`,
            [row.id, viewer.userId, assigneeChangeText('assignee', 'added', assigneeLabel),
              JSON.stringify({ kind: 'assignee', action: 'added', userId: fix.assigneeId, role: 'assignee', source: 'data_quality' })]);
        }
        await client.query('UPDATE records SET updated_at=now() WHERE id=$1 AND account_id=$2', [row.id, account]);
      } else if (check === 'missing_due') {
        const updated = await client.query('UPDATE records SET due_at=$3,updated_at=now() WHERE id=$1 AND account_id=$2 AND due_at IS NULL', [row.id, account, fix.dueAt]);
        if ((updated.rowCount ?? 0) > 0) {
          await client.query(`INSERT INTO record_actions(record_id,author_id,type,payload) VALUES($1,$2,'field_change',$3::jsonb)`,
            [row.id, viewer.userId, JSON.stringify({
              changes: [{ key: 'dueAt', label: 'Срок', old: null, new: dueIso }],
              source: 'data_quality',
            })]);
        }
      } else if (check === 'deleted_counterparty') {
        await client.query('UPDATE records SET counterparty_id=NULL,updated_at=now() WHERE id=$1 AND account_id=$2', [row.id, account]);
      }
      await client.query(`INSERT INTO record_actions(record_id,author_id,type,text,payload) VALUES($1,$2,'system',$3,$4)`,
        [row.id, viewer.userId, t('Исправлено в центре качества данных: {v0}', { v0: t(QUALITY_CHECKS[check].label) }),
          JSON.stringify({ kind: 'data_quality', check, fix })]);
    }
    await auditPermissionChange('data_quality_fix', 'check:' + check, { recordIds: ids }, { recordIds: ids, fix }, client);
    return { changed: rows.length };
  });
}
