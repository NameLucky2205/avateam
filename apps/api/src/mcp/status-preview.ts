// Предпросмотр смены статуса (dry_run=true для MCP set_status, GitLab #457).
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { readScopeOf } from '../dev/project-access.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { InvalidToolArgs } from './args.js';
import { t } from '@avateam/shared';

export interface StatusPreviewInput {
  recordId: number;
  objectTypeKey: string;
  currentStatus: string | null;
  statusKey: string;
  closeChildren: boolean;
  viewer: Viewer;
}

/** Проверить существование целевого статуса и открытые подзадачи без изменения записи. */
export async function previewSetStatus(input: StatusPreviewInput): Promise<Record<string, unknown>> {
  const acc = await accountId();
  const target = (await pool.query<{ key: string; name: string; active: boolean }>(
    `SELECT s.key, s.name, s.active
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       JOIN statuses s ON s.status_set_id = ot.status_set_id
      WHERE r.id = $1 AND r.account_id = $2 AND s.key = $3`,
    [input.recordId, acc, input.statusKey],
  )).rows[0];

  if (!target) {
    throw new InvalidToolArgs(t('Статус "{v0}" не найден для типа "{v1}"', { v0: input.statusKey, v1: input.objectTypeKey }), {
      code: 'invalid_status',
      hint: 'Проверьте доступные статусы типа через list_object_types или карточку записи.',
    });
  }

  let openChildren: Array<{ id: number; title: string }> = [];
  let hiddenOpenChildrenCount = 0;

  if (target.active === false) {
    const visibility = await readScopeOf(input.viewer);
    const params: unknown[] = [input.recordId, acc];
    const visibleSql = `(TRUE ${recordReadScopeSql(input.viewer, params, visibility)})`;
    const rows = (await pool.query<{ id: number | string; title: string; visible: boolean }>(
      `SELECT r.id, r.title, ${visibleSql} AS visible
         FROM records r
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.parent_id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL AND s.active IS DISTINCT FROM false
        ORDER BY r.id`,
      params,
    )).rows;
    openChildren = rows
      .filter((r) => r.visible === true)
      .map((r) => ({ id: Number(r.id), title: r.title }));
    hiddenOpenChildrenCount = rows.length - openChildren.length;
  }

  return {
    dryRun: true,
    recordId: input.recordId,
    currentStatus: input.currentStatus,
    targetStatus: target.key,
    targetStatusName: target.name,
    closesRecord: target.active === false,
    closeChildren: input.closeChildren,
    openChildren,
    hiddenOpenChildrenCount,
    hint: 'Ничего не изменено. Для смены статуса повторите set_status с dry_run=false.',
  };
}
