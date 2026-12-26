// «Люди и загрузка» (GitLab #395): кто сколько взял в идущие спринты.
//
// Отсюда уходят только факты: спринты, их задачи, люди и их ёмкость. Счёт — в
// apps/web/src/dev/people-load.ts: экран пересчитывает его на месте, когда
// меняют спринт или единицу. Запросов всегда одинаковое число — ни одного на
// человека и ни одного на задачу.
//
// Закрытые проекты отсекаются до счёта. Спринт, задача и состав такого проекта не
// попадают в ответ ни числом, ни названием.
import type { ProjectRole } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { visibleDataSql } from '../permissions.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { isSprintRecordDone } from './board-sprints-types.js';
import { boardCardBlockers, canChangeCardSql, readableBoardProjectSql } from './boards.js';
import { listUserCapacities, type ActorKind, type EffectiveCapacity } from './capacity.js';
import { estimateSql } from './estimate-sql.js';
import { visibleProductsOf, type ProductRef } from './products.js';
import { notHiddenSql, readScopeOf, type ReadScope } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { rolesOfPeople } from './project-roles.js';

export interface LoadSprint {
  /** `sprint:12` — спринт доски, `board:40` — доска-спринт прежнего образца. */
  key: string;
  boardId: number;
  name: string;
  startsOn: string | null;
  endsOn: string | null;
  /** Ёмкость команды в очках; null — не указана. */
  capacity: number | null;
  projectId: number | null;
  projectName: string | null;
  /** Продукт проекта; null — продукта нет или смотрящему он не виден. */
  product: ProductRef | null;
  /** Участники проекта, кроме наблюдателей: между ними делится ёмкость, им же предлагаем задачи. */
  teamIds: number[];
  /** Из них ответственные: отвечают за проект, но работу спринта могут и не делать. */
  leadIds: number[];
}

export interface LoadTask {
  id: number;
  key: string;
  title: string;
  sprintKey: string;
  estimate: number | null;
  done: boolean;
  cancelled: boolean;
  /** Ею занимаются сейчас: колонка «в работе» или такой же статус. */
  active: boolean;
  columnName: string;
  /** По порядку назначения: первый отвечает за задачу, на него она и считается. */
  assigneeIds: number[];
  blockedBy: string[];
  canChange: boolean;
}

export interface LoadPerson {
  userId: number;
  name: string;
  login: string;
  kind: ActorKind;
  /** null — учётка не активна или это не сотрудник: брать новое он не может. */
  capacity: EffectiveCapacity | null;
  canEditCapacity: boolean;
  roles: ProjectRole[];
  /** Все открытые задачи человека, в том числе вне спринтов. */
  openCount: number;
  inProgressCount: number;
}

export interface PeopleLoad {
  sprints: LoadSprint[];
  tasks: LoadTask[];
  people: LoadPerson[];
}

interface Assignee { id: number; name: string; login: string; agent: boolean }

/** Идущие спринты: активные внутри досок и незакрытые доски-спринты, которые уже начались. */
const RUNNING_SPRINTS_SQL = `
  SELECT 'sprint:' || sp.id AS key, sp.id AS sprint_id, sp.board_id, sp.name, sp.starts_on, sp.ends_on, sp.capacity
    FROM dev_board_sprints sp WHERE sp.account_id = $1 AND sp.state = 'active'
  UNION ALL
  SELECT 'board:' || sb.id, NULL::bigint, sb.id, sb.name, sb.starts_on, sb.ends_on, sb.capacity
    FROM boards sb WHERE sb.account_id = $1 AND sb.kind = 'sprint' AND (sb.starts_on IS NULL OR sb.starts_on <= CURRENT_DATE)`;

async function readSprints(acc: number, viewer: Viewer, visibility: ReadScope): Promise<Array<Omit<LoadSprint, 'product' | 'teamIds' | 'leadIds'>>> {
  const params: unknown[] = [acc];
  const boardScope = notHiddenSql('b.project_id', visibility.hiddenIds ?? [], params);
  const readScope = recordReadScopeSql(viewer, params, visibility);
  const { rows } = await pool.query<Omit<LoadSprint, 'product' | 'teamIds' | 'leadIds'>>(
    `WITH running AS MATERIALIZED (${RUNNING_SPRINTS_SQL})
     SELECT sp.key, sp.board_id AS "boardId", sp.name, sp.capacity::float8 AS capacity,
            to_char(sp.starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(sp.ends_on, 'YYYY-MM-DD') AS "endsOn",
            b.project_id AS "projectId", p.title AS "projectName"
       FROM running sp
       JOIN boards b ON b.id = sp.board_id AND b.account_id = $1 AND b.archived_at IS NULL AND b.closed_at IS NULL
       LEFT JOIN records p ON p.id = b.project_id AND p.account_id = $1
      WHERE ${boardScope} ${readableBoardProjectSql(readScope)}
      ORDER BY p.title NULLS LAST, sp.ends_on NULLS LAST, sp.key`, params);
  return rows.map((s) => ({ ...s, boardId: Number(s.boardId), projectId: s.projectId == null ? null : Number(s.projectId) }));
}

type TaskRow = Omit<LoadTask, 'key' | 'done' | 'cancelled' | 'assigneeIds' | 'blockedBy'> & {
  statusKey: string | null; statusActive: boolean | null; columnStage: string | null; assignees: Assignee[] | null;
};

/** Задачи этих спринтов. Задача двух спринтов сразу считается один раз — по главной доске. */
async function readTasks(acc: number, sprintKeys: readonly string[], viewer: Viewer, visibility: ReadScope): Promise<TaskRow[]> {
  if (!sprintKeys.length) return [];
  const params: unknown[] = [acc, [...sprintKeys]];
  const readScope = recordReadScopeSql(viewer, params, visibility);
  const canChange = canChangeCardSql(viewer, params);
  const { rows } = await pool.query<TaskRow>(
    `WITH running AS MATERIALIZED (SELECT * FROM (${RUNNING_SPRINTS_SQL}) x WHERE x.key = ANY($2::text[])),
     member AS MATERIALIZED (
       SELECT sp.key, sp.board_id, sr.record_id FROM running sp JOIN dev_sprint_records sr ON sr.sprint_id = sp.sprint_id
       UNION ALL
       SELECT sp.key, sp.board_id, l.record_id FROM running sp JOIN record_locations l ON sp.sprint_id IS NULL AND l.board_id = sp.board_id
     )
     SELECT DISTINCT ON (r.id) r.id, r.title, m.key AS "sprintKey",
            ${visibleDataSql(viewer.role, 'r.object_type_id', 'estimate', estimateSql())} AS estimate,
            s.key AS "statusKey", s.active AS "statusActive", bc.stage AS "columnStage", bc.name AS "columnName",
            (bc.stage = 'active' OR s.key IS NOT DISTINCT FROM 'in_progress') AS active,
            ${canChange} AS "canChange",
            (SELECT json_agg(json_build_object('id', u.id, 'name', ${displayNameSql('u')}, 'login', u.login, 'agent', u.kind = 'agent')
                             ORDER BY ra.assigned_seq)
               FROM record_assignees ra JOIN users u ON u.id = ra.user_id AND u.account_id = $1
              WHERE ra.record_id = r.id AND ra.role = 'assignee') AS assignees
       FROM member m
       JOIN records r ON r.id = m.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
       JOIN object_types t ON t.id = r.object_type_id
       -- Снятая с доски задача в спринте не считается — как на экране «Спринт».
       JOIN record_locations l ON l.record_id = r.id AND l.board_id = m.board_id
       JOIN board_columns bc ON bc.id = l.column_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE TRUE ${readScope}
      ORDER BY r.id, l.is_primary DESC, m.key`, params);
  return rows.map((r) => ({ ...r, id: Number(r.id), assignees: r.assignees?.map((a) => ({ ...a, id: Number(a.id) })) ?? [] }));
}

/** Команды проектов со спринтом. Проекты уже проверены: их отдал readSprints. */
async function readTeams(acc: number, projectIds: readonly number[]): Promise<Map<number, Pick<LoadSprint, 'teamIds' | 'leadIds'>>> {
  if (!projectIds.length) return new Map();
  const { rows } = await pool.query<{ projectId: string; userIds: Array<number | string>; leadIds: Array<number | string> | null }>(
    `SELECT ra.record_id AS "projectId", array_agg(DISTINCT ra.user_id) AS "userIds",
            array_agg(DISTINCT ra.user_id) FILTER (WHERE ra.role = 'assignee') AS "leadIds"
       FROM record_assignees ra JOIN users u ON u.id = ra.user_id AND u.account_id = $1 AND u.status = 'active' AND u.kind IN ('staff', 'agent')
      WHERE ra.record_id = ANY($2::bigint[]) AND ra.role IN ('assignee', 'participant')
      GROUP BY ra.record_id`, [acc, [...projectIds]]);
  return new Map(rows.map((r) => [Number(r.projectId), { teamIds: r.userIds.map(Number), leadIds: (r.leadIds ?? []).map(Number) }]));
}

/** Открытые задачи по людям: чем занят тот, у кого спринта нет. */
async function readOpenCounts(acc: number, viewer: Viewer, visibility: ReadScope): Promise<Map<number, { open: number; inProgress: number }>> {
  const params: unknown[] = [acc];
  const readScope = recordReadScopeSql(viewer, params, visibility);
  const { rows } = await pool.query<{ userId: string; open: number; inProgress: number }>(
    `SELECT ra.user_id AS "userId", count(*)::int AS open, (count(*) FILTER (WHERE s.key = 'in_progress'))::int AS "inProgress"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
       JOIN statuses s ON s.id = r.status_id AND s.active
       JOIN record_assignees ra ON ra.record_id = r.id AND ra.role = 'assignee'
      WHERE r.account_id = $1 AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL} AND ${RECORD_OPEN_SQL} ${readScope}
      GROUP BY ra.user_id`, params);
  return new Map(rows.map((r) => [Number(r.userId), { open: r.open, inProgress: r.inProgress }]));
}

export async function readPeopleLoad(viewer: Viewer, now: Date = new Date()): Promise<PeopleLoad> {
  // Первым: посторонним список людей закрыт, дальше читать незачем.
  const { items: staff } = await listUserCapacities(viewer, now);
  const acc = await accountId();
  const visibility = await readScopeOf(viewer);
  const heads = await readSprints(acc, viewer, visibility);
  const projectIds = [...new Set(heads.flatMap((s) => (s.projectId == null ? [] : [s.projectId])))];
  const [rows, teams, products, roles, counts] = await Promise.all([
    readTasks(acc, heads.map((s) => s.key), viewer, visibility),
    readTeams(acc, projectIds),
    visibleProductsOf(viewer, projectIds),
    rolesOfPeople(acc, viewer, visibility),
    readOpenCounts(acc, viewer, visibility),
  ]);
  const ids = rows.map((r) => r.id);
  const [blockers, projectKeys] = await Promise.all([
    boardCardBlockers(ids, acc, viewer, visibility),
    projectKeysOfRecords(ids, acc),
  ]);
  const keyOf = taskKeyFormatter(projectKeys);

  const people: LoadPerson[] = staff.map((u) => ({
    userId: u.userId, name: u.name, login: u.login, kind: u.actorKind, capacity: u.capacity, canEditCapacity: u.canEdit,
    roles: roles.get(u.userId) ?? [], openCount: counts.get(u.userId)?.open ?? 0, inProgressCount: counts.get(u.userId)?.inProgress ?? 0,
  }));
  // Задача на отключённом сотруднике не пропадает: иначе сумма по людям не сойдётся со спринтом.
  const known = new Set(people.map((p) => p.userId));
  for (const a of rows.flatMap((r) => r.assignees ?? [])) {
    if (known.has(a.id)) continue;
    known.add(a.id);
    people.push({
      userId: a.id, name: a.name, login: a.login, kind: a.agent ? 'agent' : 'human', capacity: null, canEditCapacity: false,
      roles: [], openCount: counts.get(a.id)?.open ?? 0, inProgressCount: counts.get(a.id)?.inProgress ?? 0,
    });
  }

  return {
    sprints: heads.map((s) => ({
      ...s,
      product: (s.projectId != null && products.get(s.projectId)) || null,
      ...((s.projectId != null && teams.get(s.projectId)) || { teamIds: [], leadIds: [] }),
    })),
    tasks: rows.map((r) => {
      const done = isSprintRecordDone(r);
      const cancelled = r.statusKey === 'cancelled';
      return {
        id: r.id, key: keyOf(r.id), title: r.title, sprintKey: r.sprintKey, estimate: r.estimate, done, cancelled,
        active: r.active && !done && !cancelled, columnName: r.columnName, canChange: r.canChange,
        assigneeIds: (r.assignees ?? []).map((a) => a.id), blockedBy: blockers.get(r.id)?.blockedByKeys ?? [],
      };
    }),
    people,
  };
}
