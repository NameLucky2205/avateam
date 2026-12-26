// Уведомление исполнителей зависимых задач при закрытии блокера (GitLab #335).
//
// Когда задача-блокер переходит в конечный статус (active = false), находим
// открытые не удалённые задачи, связанные через:
//   • from_id = blocker AND kind = 'blocks'   (блокер блокирует зависимую), или
//   • to_id   = blocker AND kind = 'depends'  (зависимая зависит от блокера),
// считаем оставшиеся открытые блокеры каждой зависимой задачи и уведомляем её
// исполнителей (record_assignees, кроме инициатора перехода) через notifyMany.

import type pg from 'pg';
import { logger } from '../logger.js';
import { notifyMany } from '../notifications.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { runWithPermissionRole } from '../permission-context.js';
import { recordReadScopeSql, type Viewer } from '../records/scope.js';
import { projectKeysOfRecords, projectTaskKey } from './project-key.js';

export interface BlockerRecordRef {
  id: number;
  title: string;
}

export interface DependentRecordRow {
  id: number | string;
  title: string | null;
  remainingBlockerIds: Array<number | string>;
  assigneeIds: Array<number | string> | null;
}

/** В тексте есть обе задачи. Видимость считаем под правами получателя, а не инициатора. */
async function visibleRecordsByRecipient(
  db: pg.PoolClient, acc: number, blockerId: number, actorId: number | null, rows: DependentRecordRow[],
): Promise<Map<number, Set<number>>> {
  const recordsByRecipient = new Map<number, Set<number>>();
  for (const row of rows) {
    for (const id of row.assigneeIds ?? []) {
      const uid = Number(id);
      if (!Number.isSafeInteger(uid) || uid <= 0 || uid === actorId) continue;
      const records = recordsByRecipient.get(uid) ?? new Set([blockerId]);
      records.add(Number(row.id));
      for (const remaining of row.remainingBlockerIds) records.add(Number(remaining));
      recordsByRecipient.set(uid, records);
    }
  }
  const access = new Map<number, Set<number>>();
  if (!recordsByRecipient.size) return access;
  const users = await db.query<Viewer>(
    `SELECT id AS "userId", role, is_staff AS "isStaff" FROM users
      WHERE account_id = $1 AND id = ANY($2::bigint[]) AND status = 'active'`,
    [acc, [...recordsByRecipient.keys()]],
  );
  for (const viewer of users.rows) {
    const records = recordsByRecipient.get(viewer.userId);
    if (!records) continue;
    try {
      await runWithPermissionRole(viewer.userId, async () => {
        const params: unknown[] = [acc, [...records]];
        const scope = recordReadScopeSql(viewer, params);
        const visible = await db.query<{ id: number }>(
          `SELECT r.id FROM records r
            WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
          params,
        );
        const ids = new Set(visible.rows.map(r => Number(r.id)));
        if (ids.has(blockerId)) access.set(viewer.userId, ids);
      }, db);
    } catch (error) {
      // Получателя могли деактивировать после загрузки списка.
      if ((error as { status?: number } | null)?.status !== 403) throw error;
    }
  }
  return access;
}

/** Единый ключ задачи разработки (как на доске и в Git-панели). */
export function blockerTaskKey(recordId: number, projectKey?: string | null): string {
  return projectTaskKey(recordId, projectKey);
}

/** Текст уведомления о закрытии блокера для зависимой задачи. */
export function formatBlockerClosedMessage(
  blocker: BlockerRecordRef,
  dependent: BlockerRecordRef,
  remainingBlockers: number,
  projectKey?: string | null,
): string {
  const key = blockerTaskKey(blocker.id, projectKey);
  const blockerTitle = blocker.title.trim() || `#${blocker.id}`;
  const depTitle = dependent.title.trim() || `#${dependent.id}`;
  if (remainingBlockers <= 0) {
    return `Блокер ${key} «${blockerTitle}» закрыт. У задачи «${depTitle}» больше нет видимых блокеров.`;
  }
  return `Блокер ${key} «${blockerTitle}» закрыт для «${depTitle}» (осталось блокеров: ${remainingBlockers})`;
}

/**
 * Уведомить исполнителей открытых задач, которые ждали закрывшийся блокер.
 * Ошибки уведомлений перехватываются и не ломают смену статуса (внутри реальной
 * транзакции используется SAVEPOINT, чтобы ошибка не переводила tx в aborted).
 */
export async function notifyBlockedRecordsOnBlockerClosed(
  db: pg.PoolClient,
  acc: number,
  blocker: BlockerRecordRef,
  actorId: number | null,
): Promise<number> {
  const useSavepoint = typeof (db as { release?: unknown }).release === 'function';
  if (useSavepoint) {
    await db.query('SAVEPOINT sp_blocker_notify');
  }
  try {
    const { rows } = await db.query<DependentRecordRow>(
      `WITH dependents AS (
         SELECT DISTINCT dep_id
           FROM (
             SELECT l.to_id AS dep_id
               FROM record_links l
              WHERE l.from_id = $2 AND l.kind = 'blocks'
             UNION
             SELECT l.from_id AS dep_id
               FROM record_links l
              WHERE l.to_id = $2 AND l.kind = 'depends'
           ) raw
       )
       SELECT r.id,
              r.title,
              ARRAY(
                SELECT DISTINCT bl.b_id
                  FROM (
                    SELECT l2.from_id AS b_id
                      FROM record_links l2
                     WHERE l2.to_id = r.id AND l2.kind = 'blocks'
                    UNION
                    SELECT l2.to_id AS b_id
                      FROM record_links l2
                     WHERE l2.from_id = r.id AND l2.kind = 'depends'
                  ) bl
                  JOIN records br
                    ON br.id = bl.b_id
                   AND br.account_id = $1
                   AND br.deleted_at IS NULL
                  LEFT JOIN statuses bs ON bs.id = br.status_id
                 WHERE br.id <> $2
                   AND bs.active IS DISTINCT FROM false
                   AND NOT EXISTS (
                     SELECT 1 FROM record_links dl
                      WHERE dl.from_id = br.id AND dl.kind = 'duplicate'
                   )
              ) AS "remainingBlockerIds",
              COALESCE(
                ARRAY(
                  SELECT DISTINCT ra.user_id
                    FROM record_assignees ra
                   WHERE ra.record_id = r.id
                     AND ra.role = 'assignee'
                     AND ($3::bigint IS NULL OR ra.user_id <> $3)
                ),
                ARRAY[]::bigint[]
              ) AS "assigneeIds"
         FROM dependents d
         JOIN records r
           ON r.id = d.dep_id
          AND r.account_id = $1
          AND r.deleted_at IS NULL
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE ${RECORD_OPEN_SQL}
        ORDER BY r.id`,
      [acc, blocker.id, actorId],
    );

    const access = await visibleRecordsByRecipient(db, acc, blocker.id, actorId, rows);
    let notifiedRecords = 0;
    let blockerKey: string | null | undefined;
    for (const row of rows) {
      const depId = Number(row.id);
      // Ключ проекта блокера один на все уведомления — спрашиваем базу один раз.
      const groups = new Map<number, number[]>();
      for (const uid of new Set((row.assigneeIds ?? []).map(Number))) {
        const visible = access.get(uid);
        if (!visible?.has(depId)) continue;
        const remaining = row.remainingBlockerIds.filter(id => visible.has(Number(id))).length;
        const group = groups.get(remaining) ?? [];
        group.push(uid);
        groups.set(remaining, group);
      }
      for (const [remaining, recipients] of groups) {
        const text = formatBlockerClosedMessage(blocker, { id: depId, title: String(row.title ?? '') }, remaining,
          blockerKey ??= (await projectKeysOfRecords([blocker.id], acc, db)).get(blocker.id) ?? null);
        await notifyMany(acc, recipients, 'blocker_resolved', text, depId, db);
      }
      if (groups.size) notifiedRecords += 1;
    }

    if (useSavepoint) {
      await db.query('RELEASE SAVEPOINT sp_blocker_notify');
    }
    return notifiedRecords;
  } catch (err) {
    if (useSavepoint) {
      try {
        await db.query('ROLLBACK TO SAVEPOINT sp_blocker_notify');
        await db.query('RELEASE SAVEPOINT sp_blocker_notify');
      } catch {
        // Игнорируем ошибку отката savepoint, если соединение уже разорвано.
      }
    }
    logger.warn({ err, blockerId: blocker.id }, 'blocker-notify failed');
    return 0;
  }
}
