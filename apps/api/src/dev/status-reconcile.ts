import { createHash, randomUUID } from 'node:crypto';
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { can } from '../permissions.js';
import { assertMayChangeTask, recordReadScopeSql, type Viewer } from '../records.js';
import { assertBoardManage } from './boards.js';
import { hiddenProjectRecordIds } from './project-access.js';
import { planColumnReconciliation, type ReconcileColumn, type ReconcileRecord } from './status-reconcile-rules.js';

export async function previewStatusReconciliation(boardId: number, viewer: Viewer) {
  await assertBoardManage(boardId, viewer);
  const acc = await accountId();
  const board = (await pool.query('SELECT closed_at FROM boards WHERE id=$1 AND account_id=$2', [boardId, acc])).rows[0];
  const columns = (await pool.query(`SELECT id,name,status_key AS "statusKey",stage,position FROM board_columns
    WHERE board_id=$1 AND account_id=$2 ORDER BY position,id`, [boardId, acc])).rows as ReconcileColumn[];
  const params: unknown[] = [boardId, acc];
  const scope = recordReadScopeSql(viewer, params, { hiddenIds: await hiddenProjectRecordIds(viewer.userId) });
  const records = (await pool.query(`SELECT r.id,r.title,l.column_id AS "columnId",ot.key AS "typeKey",
    s.key AS "statusKey",s.name AS "statusName",s.active FROM record_locations l
    JOIN records r ON r.id=l.record_id AND r.account_id=$2 AND r.deleted_at IS NULL
    JOIN object_types ot ON ot.id=r.object_type_id JOIN statuses s ON s.id=r.status_id
    WHERE l.board_id=$1 AND l.account_id=$2 ${scope} ORDER BY r.id`, params)).rows as ReconcileRecord[];
  const plan = planColumnReconciliation(columns, records);
  return { ...plan, readonly: board?.closed_at != null,
    hash: createHash('sha256').update(JSON.stringify(plan)).digest('hex') };
}

export async function applyStatusReconciliation(boardId: number, viewer: Viewer, expectedHash: string) {
  const plan = await previewStatusReconciliation(boardId, viewer);
  if (plan.readonly) throw Object.assign(new Error('Закрытый спринт доступен только для чтения'), { status: 409 });
  if (plan.hash !== expectedHash) throw Object.assign(new Error('Доска изменилась. Повторите предварительную проверку'), { status: 409 });
  for (const record of plan.moves) {
    if (!(await can(record.typeKey, viewer.role, 'edit'))) throw Object.assign(new Error('Нет прав менять одну из карточек'), { status: 403 });
    await assertMayChangeTask(record.id, viewer.userId);
  }
  const acc = await accountId();
  const batchId = randomUUID();
  await tx(async (db) => {
    const locked = await db.query('SELECT id FROM boards WHERE id=$1 AND account_id=$2 AND closed_at IS NULL AND archived_at IS NULL FOR UPDATE', [boardId, acc]);
    if (!locked.rowCount) throw Object.assign(new Error('Доска уже закрыта или архивирована'), { status: 409 });
    await assertBoardManage(boardId, viewer);
    const created = new Map<string, number>();
    for (const column of plan.newColumns) {
      const row = (await db.query(`INSERT INTO board_columns(account_id,board_id,name,status_key,stage,position)
        SELECT $1,$2,$3,$4,$5,COALESCE(MAX(position),-1)+1 FROM board_columns WHERE board_id=$2 RETURNING id`,
      [acc, boardId, column.name, column.statusKey, column.stage])).rows[0];
      created.set(column.statusKey, Number(row.id));
    }
    for (const record of plan.moves) {
      const current = (await db.query(`SELECT ot.key AS "typeKey" FROM records r JOIN object_types ot ON ot.id=r.object_type_id
        WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL FOR UPDATE OF r`, [record.id, acc])).rows[0];
      if (!current) throw Object.assign(new Error('Карточка изменилась. Повторите проверку'), { status: 409 });
      if (!(await can(String(current.typeKey), viewer.role, 'edit'))) throw Object.assign(new Error('Нет прав менять одну из карточек'), { status: 403 });
      await assertMayChangeTask(record.id, viewer.userId);
      const target = record.targetColumnId ?? created.get(record.statusKey)!;
      const moved = await db.query(`UPDATE record_locations SET column_id=$1 WHERE record_id=$2 AND board_id=$3
        AND account_id=$4 AND column_id=$5 AND EXISTS(SELECT 1 FROM records r JOIN statuses s ON s.id=r.status_id
          WHERE r.id=$2 AND r.account_id=$4 AND r.deleted_at IS NULL AND s.key=$6)`,
      [target, record.id, boardId, acc, record.columnId, record.statusKey]);
      if (!moved.rowCount) throw Object.assign(new Error('Карточка изменилась во время сверки. Ничего не перенесено — повторите проверку'), { status: 409 });
      await db.query(`INSERT INTO board_status_reconciliations(account_id,batch_id,board_id,record_id,from_column_id,to_column_id,actor_id)
        VALUES($1,$2,$3,$4,$5,$6,$7)`, [acc, batchId, boardId, record.id, record.columnId, target, viewer.userId]);
      await db.query(`INSERT INTO record_actions(record_id,author_id,type,text,payload) VALUES($1,$2,'system',$3,$4::jsonb)`,
        [record.id, viewer.userId, 'привёл колонку доски в соответствие статусу',
          JSON.stringify({ kind: 'column_move', source: 'status_reconciliation', boardId, columnId: target, fromColumnId: record.columnId, batchId })]);
    }
  });
  return { moved: plan.moves.length, createdColumns: plan.newColumns.length, batchId };
}

export async function rollbackStatusReconciliation(boardId: number, viewer: Viewer, batchId: string) {
  await assertBoardManage(boardId, viewer);
  const acc = await accountId();
  const params: unknown[] = [acc, boardId, batchId];
  const scope = recordReadScopeSql(viewer, params, { hiddenIds: await hiddenProjectRecordIds(viewer.userId) });
  const rows = (await pool.query(`SELECT j.id,j.record_id AS "recordId",j.from_column_id AS "fromColumnId",j.to_column_id AS "toColumnId",ot.key AS "typeKey"
    FROM board_status_reconciliations j JOIN records r ON r.id=j.record_id AND r.account_id=$1 AND r.deleted_at IS NULL
    JOIN object_types ot ON ot.id=r.object_type_id
    WHERE j.account_id=$1 AND j.board_id=$2 AND j.batch_id=$3 AND j.rolled_back_at IS NULL ${scope}`, params)).rows;
  for (const row of rows) {
    if (!(await can(String(row.typeKey), viewer.role, 'edit'))) throw Object.assign(new Error('Нет прав менять одну из карточек'), { status: 403 });
    await assertMayChangeTask(Number(row.recordId), viewer.userId);
  }
  let rolledBack = 0;
  await tx(async (db) => {
    const locked = await db.query('SELECT id FROM boards WHERE id=$1 AND account_id=$2 AND closed_at IS NULL AND archived_at IS NULL FOR UPDATE', [boardId, acc]);
    if (!locked.rowCount) throw Object.assign(new Error('Закрытый спринт доступен только для чтения'), { status: 409 });
    await assertBoardManage(boardId, viewer);
    for (const row of rows) {
      // Повторяем право после блокировки: профиль могли ограничить после предварительной проверки.
      const current = (await db.query(`SELECT ot.key AS "typeKey" FROM records r JOIN object_types ot ON ot.id=r.object_type_id
        WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL FOR UPDATE OF r`, [row.recordId, acc])).rows[0];
      if (!current) continue;
      if (!(await can(String(current.typeKey), viewer.role, 'edit'))) throw Object.assign(new Error('Нет прав менять одну из карточек'), { status: 403 });
      await assertMayChangeTask(Number(row.recordId), viewer.userId);
      const result = await db.query(`UPDATE record_locations SET column_id=$1 WHERE account_id=$2 AND record_id=$3 AND board_id=$4
        AND column_id=$5 AND EXISTS(SELECT 1 FROM board_columns WHERE id=$1 AND board_id=$4 AND account_id=$2)`,
      [row.fromColumnId, acc, row.recordId, boardId, row.toColumnId]);
      if (!result.rowCount) continue; // Более поздний ручной перенос не отменяем.
      rolledBack += 1;
      await db.query('UPDATE board_status_reconciliations SET rolled_back_at=now() WHERE id=$1 AND account_id=$2', [row.id, acc]);
      await db.query(`INSERT INTO record_actions(record_id,author_id,type,text,payload) VALUES($1,$2,'system',$3,$4::jsonb)`,
        [row.recordId, viewer.userId, 'отменил согласование колонки со статусом',
          JSON.stringify({ kind: 'column_move', source: 'status_reconciliation_rollback', boardId, columnId: row.fromColumnId, batchId })]);
    }
  });
  return { rolledBack, skipped: rows.length - rolledBack };
}
