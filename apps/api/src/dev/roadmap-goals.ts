import { pool, tx } from '../db.js';
import { NOT_DUPLICATE_SQL } from '../record-open.js';
import { emit } from '../events.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { prepareRecordCreate } from '../records/validation.js';
import { teamForNewRecord } from '../teams.js';
import { can } from '../permissions.js';
import { assertMayChangeTask, recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { readScopeForRecords, type ReadScope } from './project-access.js';
import type { ProjectHealth } from './project-updates.js';

export const GOAL_STATES = ['planned', 'active', 'achieved', 'cancelled'] as const;
export type GoalState = (typeof GOAL_STATES)[number];
export interface GoalInput {
  title: string;
  quarter: string;
  state: GoalState;
  health: ProjectHealth | null;
  projectIds: number[];
}
interface GoalRow {
  id: number;
  ownerId: number;
  owner: string;
  title: string;
  quarter: string;
  state: GoalState;
  health: ProjectHealth | null;
  revision: number;
  observer: boolean;
  projectIds: number[];
}

const error = (status: number, message: string) => Object.assign(new Error(message), { status });
export function assertRoadmapStaff(viewer: Viewer): void {
  if (!viewer.isStaff) throw error(403, 'Роадмап доступен только сотрудникам');
}

/** Только видимые проекты могут попасть в ответ, даже в виде ID или в знаменателе. */
export function goalProgress(
  projectIds: readonly number[],
  accessible: ReadonlyMap<number, { done: boolean; cancelled: boolean }>,
): { projectIds: number[]; percent: number | null } {
  const ids = [...new Set(projectIds.map(Number))].filter((id) => accessible.has(id));
  const included = ids.filter((id) => !accessible.get(id)!.cancelled);
  const completed = included.filter((id) => accessible.get(id)!.done).length;
  return { projectIds: ids, percent: included.length ? Math.floor(completed * 100 / included.length) : null };
}

export async function roadmapGoals(
  viewer: Viewer,
  acc: number,
  visibility: ReadScope,
  projects: ReadonlyMap<number, { done: boolean; cancelled: boolean }>,
) {
  const params: unknown[] = [acc, viewer.userId];
  const scope = recordReadScopeSql(viewer, params, visibility);
  const [goals, canCreate, canEdit] = await Promise.all([
    pool.query<GoalRow>(
      `SELECT r.id, r.title, g.quarter, g.state, g.health, g.revision, g.owner_id AS "ownerId",
              ${displayNameSql('u')} AS owner,
              EXISTS (SELECT 1 FROM record_assignees a WHERE a.record_id=r.id AND a.user_id=$2 AND a.role='auditor') AS observer,
              ARRAY(SELECT l.project_id FROM dev_goal_projects l
                    WHERE l.account_id=$1 AND l.goal_id=r.id ORDER BY l.project_id) AS "projectIds"
         FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='goal'
         JOIN dev_goals g ON g.record_id=r.id AND g.account_id=r.account_id
         JOIN users u ON u.id=g.owner_id AND u.account_id=g.account_id
        WHERE r.account_id=$1 AND r.deleted_at IS NULL ${scope}
        ORDER BY g.quarter DESC, r.id DESC`, params,
    ),
    can('goal', viewer.role, 'create'),
    can('goal', viewer.role, 'edit'),
  ]);
  return {
    canCreateGoal: canCreate && await can('goal', viewer.role, 'view'),
    goals: goals.rows.map(({ projectIds, observer, ...goal }) => ({
      ...goal,
      ...goalProgress(projectIds, projects),
      canEdit: canEdit && !observer && Number(goal.ownerId) === viewer.userId,
    })),
  };
}

/** Владелец фиксирует итог вручную. Скрытые связи не перезаписываем. */
export async function saveRoadmapGoal(
  viewer: Viewer, input: GoalInput, existing?: { id: number; revision: number },
): Promise<{ id: number }> {
  assertRoadmapStaff(viewer);
  return runWithActorPermissions(viewer.userId, () => saveInContext(viewer, input, existing));
}

async function saveInContext(
  viewer: Viewer, input: GoalInput, existing?: { id: number; revision: number },
): Promise<{ id: number }> {
  if (!(await can('goal', viewer.role, 'view')) || !(await can('goal', viewer.role, existing ? 'edit' : 'create'))) {
    throw error(403, 'Недостаточно прав для изменения целей');
  }
  const acc = await accountId();
  if (existing) await assertMayChangeTask(existing.id, viewer.userId);
  const creation = existing ? null : await prepareRecordCreate(
    acc, { objectTypeKey: 'goal', title: input.title, data: {}, assigneeIds: [] }, viewer.userId, 'roadmap',
  );
  const teamId = existing ? null : await teamForNewRecord(viewer.userId);
  const projectIds = [...new Set(input.projectIds)];
  const params: unknown[] = [acc];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, projectIds));
  // Для сохранения нужно видеть и проекты, убранные из формы. Ограничиваем
  // выборку явно запрошенными и уже связанными с этой целью проектами.
  return tx(async (c) => {
    const active = await c.query(
      `SELECT id FROM users WHERE account_id=$1 AND id=$2 AND status='active' AND kind='staff' AND type='user' FOR SHARE`,
      [acc, viewer.userId],
    );
    if (!active.rowCount) throw error(403, 'Владельцем цели должен быть активный сотрудник');
    let id: number;
    if (existing) {
      id = existing.id;
      const goal = (await c.query<{ ownerId: number; revision: number }>(
        `SELECT g.owner_id AS "ownerId", g.revision
           FROM dev_goals g JOIN records r ON r.id=g.record_id AND r.account_id=g.account_id
           JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='goal'
          WHERE g.account_id=$1 AND g.record_id=$2 AND r.deleted_at IS NULL FOR UPDATE OF g,r`, [acc, id],
      )).rows[0];
      if (!goal) throw error(404, 'Цель не найдена');
      if (Number(goal.ownerId) !== viewer.userId) throw error(403, 'Цель может изменить только её владелец');
      if (goal.revision !== existing.revision) throw error(409, 'Цель уже изменилась. Обновите роадмап.');
      await c.query('UPDATE records SET title=$3, updated_at=now() WHERE account_id=$1 AND id=$2', [acc, id, input.title]);
      await c.query(
        'UPDATE dev_goals SET quarter=$3, state=$4, health=$5, revision=revision+1 WHERE account_id=$1 AND record_id=$2',
        [acc, id, input.quarter, input.state, input.health],
      );
    } else {
      if (!creation) throw error(409, 'Не настроен тип цели');
      const row = (await c.query<{ id: number }>(
        `INSERT INTO records (account_id, object_type_id, author_id, title, team_id, data, status_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [acc, creation.ot.id, viewer.userId, input.title, teamId, JSON.stringify(creation.userData), creation.status?.id ?? null],
      )).rows[0];
      if (!row) throw error(409, 'Для этого аккаунта ещё не настроены цели');
      id = Number(row.id);
      await c.query(
        'INSERT INTO dev_goals (account_id,record_id,owner_id,quarter,state,health) VALUES ($1,$2,$3,$4,$5,$6)',
        [acc, id, viewer.userId, input.quarter, input.state, input.health],
      );
    }
    const pid = params.push(projectIds);
    const allowed = await c.query(
      `SELECT r.id FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='project'
        WHERE r.account_id=$1 AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL} AND r.id=ANY($${pid}::bigint[]) ${scope} FOR SHARE OF r`,
      params,
    );
    if (allowed.rowCount !== projectIds.length) throw error(404, 'Один из проектов больше недоступен');
    if (existing) {
      const removeParams: unknown[] = [acc, id, projectIds];
      const removeScope = recordReadScopeSql(viewer, removeParams);
      await c.query(
        `DELETE FROM dev_goal_projects l USING records r
          WHERE l.account_id=$1 AND l.goal_id=$2 AND l.project_id=r.id AND r.account_id=$1
            AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL} AND NOT (r.id=ANY($3::bigint[])) ${removeScope}`, removeParams,
      );
    }
    await c.query(
      `INSERT INTO dev_goal_projects(account_id,goal_id,project_id)
       SELECT $1,$2,unnest($3::bigint[]) ON CONFLICT DO NOTHING`, [acc, id, projectIds],
    );
    await c.query(
      `INSERT INTO record_actions(record_id,author_id,type,text,payload)
       VALUES ($1,$2,'system',$3,$4::jsonb)`,
      [id, viewer.userId, existing ? 'Цель обновлена' : 'Цель создана',
        JSON.stringify({ kind: 'goal', quarter: input.quarter, state: input.state, health: input.health })],
    );
    await emit(c, {
      accountId: acc, aggregateType: 'record', aggregateId: id, actorId: viewer.userId,
      type: existing ? 'record.updated' : 'record.created',
      payload: existing ? { changed: ['goal'] } : { objectTypeKey: 'goal' },
    });
    return { id };
  });
}
