// Дежурство по кругу (round-robin) для входящих разработки (GitLab #354, #157).
//
// project_id = 0 хранит общий список дежурных аккаунта; положительный
// project_id — список дежурных конкретного проекта (приоритетнее общего).
// Сдвиг cursor_index выполняется атомарно под FOR UPDATE в транзакции.

import { assertAssignableUsers, CAN_BE_ASSIGNEE_SQL } from '../assignee-validation.js';
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { isManagerRole } from '../record-rights.js';
import type { Viewer } from '../records.js';
import { assertProjectAccess, getProjectVisibility } from './project-access.js';

export interface IntakeDutyConfig {
  projectId: number;
  userIds: number[];
  cursorIndex: number;
  canManage: boolean;
}

/** Может ли пользователь менять список дежурных: администратор/владелец или редактор доски/проекта. */
export async function canManageIntakeDuty(
  acc: number,
  projectId: number,
  viewer: Viewer,
): Promise<boolean> {
  if (!viewer.isStaff) return false;
  if (isManagerRole(viewer.role)) return true;

  if (projectId > 0) {
    try {
      const vis = await getProjectVisibility(projectId, viewer);
      if (vis.canManage) return true;
    } catch {
      return false;
    }
    const { rows } = await pool.query<{ ok: number }>(
      `SELECT 1 AS ok
         FROM boards
        WHERE account_id = $1
          AND project_id = $2
          AND created_by = $3
          AND closed_at IS NULL
        LIMIT 1`,
      [acc, projectId, viewer.userId],
    );
    return rows.length > 0;
  }

  // Для общего списка аккаунта (project_id = 0) право есть у создателя открытой доски.
  const { rows } = await pool.query<{ ok: number }>(
    `SELECT 1 AS ok
       FROM boards
      WHERE account_id = $1
        AND created_by = $2
        AND closed_at IS NULL
      LIMIT 1`,
    [acc, viewer.userId],
  );
  return rows.length > 0;
}

/** Прочитать конфигурацию дежурных (projectId = 0 — общая по аккаунту). */
export async function getIntakeDuty(
  projectId: number | null | undefined,
  viewer: Viewer,
): Promise<IntakeDutyConfig> {
  if (!viewer.isStaff) {
    throw Object.assign(new Error('Доступно только сотрудникам'), { status: 403 });
  }
  const normalizedProjectId = projectId != null && projectId > 0 ? Math.trunc(projectId) : 0;
  if (normalizedProjectId > 0) {
    await assertProjectAccess(normalizedProjectId, viewer);
  }
  const acc = await accountId();
  const [{ rows }, canManage] = await Promise.all([
    pool.query<{ userIds: Array<number | string> | null; cursorIndex: number }>(
      `SELECT user_ids AS "userIds", cursor_index AS "cursorIndex"
         FROM dev_intake_duty
        WHERE account_id = $1 AND project_id = $2
        LIMIT 1`,
      [acc, normalizedProjectId],
    ),
    canManageIntakeDuty(acc, normalizedProjectId, viewer),
  ]);
  const row = rows[0];
  return {
    projectId: normalizedProjectId,
    userIds: (row?.userIds ?? []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0),
    cursorIndex: Number(row?.cursorIndex ?? 0),
    canManage,
  };
}

/** Обновить список дежурных по кругу (owner/admin или редактор доски/проекта). */
export async function saveIntakeDuty(
  input: { projectId?: number | null; userIds: readonly number[] },
  viewer: Viewer,
): Promise<IntakeDutyConfig> {
  if (!viewer.isStaff) {
    throw Object.assign(new Error('Доступно только сотрудникам'), { status: 403 });
  }
  const normalizedProjectId = input.projectId != null && input.projectId > 0 ? Math.trunc(input.projectId) : 0;
  if (normalizedProjectId > 0) {
    await assertProjectAccess(normalizedProjectId, viewer);
  }
  const acc = await accountId();
  const allowed = await canManageIntakeDuty(acc, normalizedProjectId, viewer);
  if (!allowed) {
    throw Object.assign(
      new Error('Настраивать дежурных по входящим может владелец, администратор или редактор доски'),
      { status: 403 },
    );
  }

  const deduped: number[] = [];
  const seen = new Set<number>();
  for (const raw of input.userIds) {
    const id = Math.trunc(Number(raw));
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    deduped.push(id);
  }

  if (deduped.length > 0) {
    await assertAssignableUsers(acc, deduped);
  }

  const { rows } = await pool.query<{ userIds: Array<number | string>; cursorIndex: number }>(
    `INSERT INTO dev_intake_duty (account_id, project_id, user_ids, cursor_index, updated_at)
     VALUES ($1, $2, $3::bigint[], 0, now())
     ON CONFLICT (account_id, project_id) DO UPDATE
       SET user_ids = EXCLUDED.user_ids,
           cursor_index = CASE
             WHEN cardinality(EXCLUDED.user_ids) = 0 THEN 0
             WHEN dev_intake_duty.cursor_index >= cardinality(EXCLUDED.user_ids) THEN 0
             ELSE dev_intake_duty.cursor_index
           END,
           updated_at = now()
     RETURNING user_ids AS "userIds", cursor_index AS "cursorIndex"`,
    [acc, normalizedProjectId, deduped],
  );

  const row = rows[0]!;
  return {
    projectId: normalizedProjectId,
    userIds: (row.userIds ?? []).map(Number),
    cursorIndex: Number(row.cursorIndex ?? 0),
    canManage: true,
  };
}

/**
 * Атомарно выбрать следующего дежурного по кругу (сначала по проекту, иначе
 * общий список project_id = 0), сдвинуть cursor_index и назначить его
 * исполнителем задачи. Возвращает userId назначенного дежурного или null.
 */
export async function assignNextDutyUser(
  acc: number,
  recordId: number,
  projectId: number | null | undefined,
): Promise<number | null> {
  const normalizedProjectId = projectId != null && projectId > 0 ? Math.trunc(projectId) : 0;
  const projectKeys = normalizedProjectId > 0 ? [normalizedProjectId, 0] : [0];

  return tx(async (c) => {
    const { rows } = await c.query<{
      projectId: number | string;
      userIds: Array<number | string> | null;
      cursorIndex: number;
    }>(
      `SELECT project_id AS "projectId",
              user_ids AS "userIds",
              cursor_index AS "cursorIndex"
         FROM dev_intake_duty
        WHERE account_id = $1
          AND project_id = ANY($2::bigint[])
        ORDER BY CASE WHEN project_id = $3 THEN 0 ELSE 1 END, project_id DESC
        FOR UPDATE`,
      [acc, projectKeys, normalizedProjectId],
    );

    // Проверяем обе очереди одним запросом, не меняя позиции в исходных списках.
    const queues = rows.map((row) => ({ ...row, userIds: (row.userIds ?? []).map(Number) }));
    const ids = queues.flatMap((row) => row.userIds).filter((n) => Number.isSafeInteger(n) && n > 0);
    if (ids.length === 0) return null;

    const activeRows = (await c.query<{ id: number | string }>(
      `SELECT id FROM users WHERE account_id = $1 AND id = ANY($2::bigint[]) AND status = 'active' AND ${CAN_BE_ASSIGNEE_SQL}`,
      [acc, ids],
    )).rows;
    const activeSet = new Set(activeRows.map((r) => Number(r.id)));
    const pickedRow = queues.find((row) => row.userIds.some((id) => activeSet.has(id)));
    if (!pickedRow) return null;
    const list = pickedRow.userIds;

    const startIdx = ((Number(pickedRow.cursorIndex ?? 0) % list.length) + list.length) % list.length;
    let chosenIdx = -1;
    for (let offset = 0; offset < list.length; offset += 1) {
      const idx = (startIdx + offset) % list.length;
      if (activeSet.has(list[idx]!)) {
        chosenIdx = idx;
        break;
      }
    }
    if (chosenIdx < 0) return null;

    const assignedUserId = list[chosenIdx]!;
    const nextCursor = (chosenIdx + 1) % list.length;

    await c.query(
      `UPDATE dev_intake_duty
          SET cursor_index = $3, updated_at = now()
        WHERE account_id = $1 AND project_id = $2`,
      [acc, Number(pickedRow.projectId), nextCursor],
    );

    await c.query(
      `INSERT INTO record_assignees (record_id, user_id, role)
       VALUES ($1, $2, 'assignee')
       ON CONFLICT (record_id, user_id, role) DO NOTHING`,
      [recordId, assignedUserId],
    );

    return assignedUserId;
  });
}
