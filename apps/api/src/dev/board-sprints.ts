// Спринты внутри постоянной доски разработки (GitLab #150, гибридный вариант C).
//
// Постоянная доска живёт непрерывно, а спринты создаются, запускаются и
// завершаются внутри неё как отдельные сущности (dev_board_sprints +
// dev_sprint_records). Старые доски-спринты (boards.kind = 'sprint') остаются
// работать без изменений.

import { withoutEmoji } from '@avateam/shared';
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { visibleDataSql } from '../permissions.js';
import { assertMayChangeTask, recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { assertBoardAccess, assertBoardManage, type BoardKind } from './boards.js';
import {
  assertDateRange,
  isSprintRecordDone,
  isSprintRecordIncomplete,
  nextAutoSprintName,
  normalizeOptionalDay,
  normalizeSprintSummary,
  normalizeUnplannedOptions,
  validateSprintName,
  type AssignSprintRecordsOptions,
  type BoardSprint,
  type BoardSprintState,
  type BoardSprintSummarySnapshot,
  type CloseBoardSprintOptions,
  type ClosedBoardSprint,
  type CreateBoardSprintInput,
  type SprintCarryTo,
  type SprintDisplacedRecord,
  type SprintLateDetail,
  type SprintTaskDecision,
  type UpdateBoardSprintPatch,
} from './board-sprints-types.js';
import { readScopeOf, type ReadScope } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { assertSprintNotEmptied, assertSprintReady, normalizeCapacity } from './sprint-plan.js';
import { estimateSql } from './estimate-sql.js';
import { assertMayDrop, changeableIds, dropFromSprint, resolveDecisions, returnToQueue } from './sprint-close.js';

export {
  nextAutoSprintName,
  normalizeUnplannedOptions,
  type AssignSprintRecordsOptions,
  type BoardSprint,
  type BoardSprintState,
  type BoardSprintSummarySnapshot,
  type CloseBoardSprintOptions,
  type ClosedBoardSprint,
  type CreateBoardSprintInput,
  type SprintCarryTo,
  type SprintDisplacedRecord,
  type SprintLateDetail,
  type UpdateBoardSprintPatch,
};

const ACTIVE_CONFLICT_MESSAGE = 'На доске уже есть активный спринт — сначала завершите его';

interface BoardHeadRow {
  id: number;
  kind: BoardKind;
  closedAt: Date | string | null;
}

interface SprintDbRow {
  id: number | string;
  boardId: number | string;
  name: string;
  goal: string | null;
  startsOn: string | null;
  endsOn: string | null;
  capacity: number | null;
  state: BoardSprintState;
  startedAt: Date | string | null;
  closedAt: Date | string | null;
  goalAchieved: boolean | null;
  retrospective: string | null;
  summary: unknown;
  createdBy: number | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface SprintRecordAggRow {
  sprintId: number | string;
  recordId: number | string;
  statusKey: string | null;
  statusActive: boolean | null;
  columnStage: string | null;
  estimate: number | string | null;
  canReadEstimate: boolean | null;
  late: boolean;
  addedAt: Date | string;
  decidedById: number | string | null;
  decidedByName: string | null;
  unplannedReason: string | null;
  displacedRecordIds: Array<number | string> | null;
}

async function loadBoardHead(
  boardId: number,
  acc: number,
  viewer: Viewer | undefined,
  opts: { requireManage: boolean; requireWritable: boolean },
): Promise<BoardHeadRow> {
  if (viewer) {
    if (opts.requireManage) await assertBoardManage(boardId, viewer);
    else await assertBoardAccess(boardId, viewer);
  }
  const row = (await pool.query(
    `SELECT id, kind, closed_at AS "closedAt"
       FROM boards
      WHERE id = $1 AND account_id = $2 AND archived_at IS NULL`,
    [boardId, acc],
  )).rows[0] as BoardHeadRow | undefined;
  if (!row) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  if (opts.requireWritable) {
    if (row.closedAt != null) {
      throw Object.assign(new Error('Доска закрыта — изменять спринты нельзя'), { status: 400 });
    }
    if (row.kind === 'sprint') {
      throw Object.assign(
        new Error('Это доска-спринт старого образца — встроенные спринты доступны на постоянных досках'),
        { status: 400 },
      );
    }
  }
  return row;
}

async function fetchBoardSprintsFromDb(
  db: Db,
  boardId: number,
  acc: number,
  viewer?: Viewer,
): Promise<BoardSprint[]> {
  const sprintsRes = await db.query<SprintDbRow>(
    `SELECT s.id, s.board_id AS "boardId", s.name, s.goal,
            to_char(s.starts_on, 'YYYY-MM-DD') AS "startsOn",
            to_char(s.ends_on, 'YYYY-MM-DD') AS "endsOn",
            s.capacity::float8 AS capacity, s.state, s.started_at AS "startedAt", s.closed_at AS "closedAt",
            s.goal_achieved AS "goalAchieved", s.retrospective, s.summary,
            s.created_by AS "createdBy", s.created_at AS "createdAt", s.updated_at AS "updatedAt"
       FROM dev_board_sprints s
      WHERE s.account_id = $1 AND s.board_id = $2
      ORDER BY
        CASE s.state WHEN 'active' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END ASC,
        CASE WHEN s.state = 'planned' THEN s.starts_on END ASC NULLS LAST,
        CASE WHEN s.state = 'planned' THEN s.id END ASC,
        CASE WHEN s.state = 'closed' THEN s.closed_at END DESC NULLS LAST,
        s.id DESC`,
    [acc, boardId],
  );
  if (sprintsRes.rows.length === 0) return [];

  const sprintIds = sprintsRes.rows.map((r) => Number(r.id));
  const recParams: unknown[] = [acc, boardId, sprintIds];
  const visibility = viewer ? await readScopeOf(viewer) : undefined;
  const readScope = viewer ? recordReadScopeSql(viewer, recParams, visibility) : '';
  const estimateExpr = visibleDataSql(viewer?.role, 'r.object_type_id', 'estimate', estimateSql());

  const canReadEstimate = visibleDataSql(viewer?.role, 'r.object_type_id', 'estimate', 'true');
  const recRes = await db.query<SprintRecordAggRow>(
    `SELECT sr.sprint_id AS "sprintId", r.id AS "recordId",
            st.key AS "statusKey", st.active AS "statusActive",
            bc.stage AS "columnStage", ${estimateExpr} AS estimate, ${canReadEstimate} AS "canReadEstimate",
            (s.started_at IS NOT NULL AND sr.added_at > s.started_at) AS late,
            sr.added_at AS "addedAt",
            COALESCE(sr.decided_by, sr.added_by) AS "decidedById",
            ${displayNameSql('du')} AS "decidedByName",
            sr.unplanned_reason AS "unplannedReason",
            COALESCE(sr.displaced_record_ids, '{}'::bigint[]) AS "displacedRecordIds"
       FROM dev_sprint_records sr
       JOIN dev_board_sprints s ON s.id = sr.sprint_id AND s.account_id = $1 AND s.board_id = $2
       JOIN records r ON r.id = sr.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
       LEFT JOIN users du ON du.id = COALESCE(sr.decided_by, sr.added_by) AND du.account_id = $1
       LEFT JOIN statuses st ON st.id = r.status_id
       LEFT JOIN record_locations rl ON rl.account_id = $1 AND rl.board_id = $2 AND rl.record_id = r.id
       LEFT JOIN board_columns bc ON bc.id = rl.column_id AND bc.account_id = $1
      WHERE sr.account_id = $1 AND sr.sprint_id = ANY($3::bigint[])
        AND (s.state = 'closed' OR rl.record_id IS NOT NULL) ${readScope}
      ORDER BY sr.added_at ASC, r.id ASC`,
    recParams,
  );

  // Вытесненные задачи проверяем через права видимости, чтобы скрытые записи чужих проектов не утекали.
  const allDisplacedIds = [
    ...new Set(
      recRes.rows
        .filter((row) => row.late)
        .flatMap((row) => (row.displacedRecordIds ?? []).map(Number).filter((id) => Number.isInteger(id) && id > 0)),
    ),
  ];
  const displacedById = new Map<number, SprintDisplacedRecord>();
  if (allDisplacedIds.length > 0) {
    const dispParams: unknown[] = [acc, allDisplacedIds];
    const dispScope = viewer ? recordReadScopeSql(viewer, dispParams, visibility) : '';
    const [dispRows, keys] = await Promise.all([
      db.query<{ id: number | string; title: string }>(
        `SELECT r.id, r.title FROM records r
          WHERE r.account_id = $1 AND r.deleted_at IS NULL AND r.id = ANY($2::bigint[]) ${dispScope}`,
        dispParams,
      ),
      projectKeysOfRecords(allDisplacedIds, acc, db),
    ]);
    const keyOf = taskKeyFormatter(keys);
    for (const r of dispRows.rows) {
      const id = Number(r.id);
      displacedById.set(id, { id, key: keyOf(id), title: r.title });
    }
  }

  const bySprint = new Map<number, SprintRecordAggRow[]>();
  for (const row of recRes.rows) {
    const sid = Number(row.sprintId);
    const list = bySprint.get(sid);
    if (list) list.push(row);
    else bySprint.set(sid, [row]);
  }

  return sprintsRes.rows.map((row) => {
    const id = Number(row.id);
    const items = bySprint.get(id) ?? [];
    let doneTasks = 0;
    let openTasks = 0;
    let totalEstimate = 0;
    let doneEstimate = 0;
    const recordIds: number[] = [];

    for (const item of items) {
      recordIds.push(Number(item.recordId));
      const pts = item.estimate == null || !Number.isFinite(Number(item.estimate)) ? 0 : Number(item.estimate);
      totalEstimate += pts;
      if (isSprintRecordDone(item)) {
        doneTasks += 1;
        doneEstimate += pts;
      } else if (isSprintRecordIncomplete(item)) {
        openTasks += 1;
      }
    }

    const summary = normalizeSprintSummary(row.summary);
    if (row.state === 'closed') {
      const visible = new Set(recordIds);
      summary.completedRecordIds = (summary.completedRecordIds ?? []).filter((id) => visible.has(id));
      summary.carriedRecordIds = (summary.carriedRecordIds ?? []).filter((id) => visible.has(id));
      if (summary.decisions) summary.decisions = summary.decisions.filter((d) => visible.has(d.recordId));
      // Оценки в снимке суммированы по всем задачам, включая недоступные сегодня.
      if (summary.totalTasks !== items.length || items.some((item) => !item.canReadEstimate)) {
        summary.completedEstimate = 0;
        summary.totalEstimate = 0;
      }
    }

    return {
      id,
      boardId: Number(row.boardId),
      name: String(row.name),
      goal: String(row.goal ?? ''),
      startsOn: row.startsOn ?? null,
      endsOn: row.endsOn ?? null,
      capacity: row.capacity ?? null,
      state: row.state,
      startedAt: row.startedAt ? new Date(String(row.startedAt)).toISOString() : null,
      closedAt: row.closedAt ? new Date(String(row.closedAt)).toISOString() : null,
      goalAchieved: row.goalAchieved == null ? null : Boolean(row.goalAchieved),
      retrospective: String(row.retrospective ?? ''),
      summary,
      createdBy: row.createdBy == null ? null : Number(row.createdBy),
      createdAt: new Date(String(row.createdAt)).toISOString(),
      updatedAt: new Date(String(row.updatedAt)).toISOString(),
      totalTasks: items.length,
      doneTasks,
      openTasks,
      totalEstimate,
      doneEstimate,
      recordIds,
      lateRecordIds: items.filter((item) => item.late).map((item) => Number(item.recordId)),
      lateDetails: items
        .filter((item) => item.late)
        .map((item): SprintLateDetail => ({
          recordId: Number(item.recordId),
          addedAt: new Date(String(item.addedAt)).toISOString(),
          decidedById: item.decidedById == null ? null : Number(item.decidedById),
          decidedByName: item.decidedByName ?? null,
          reason: item.unplannedReason ?? null,
          displaced: (item.displacedRecordIds ?? [])
            .map((did) => displacedById.get(Number(did)))
            .filter((d): d is SprintDisplacedRecord => d != null),
        })),
    };
  });
}

async function getSprintOrThrow(db: Db, boardId: number, sprintId: number, acc: number, viewer?: Viewer): Promise<BoardSprint> {
  const all = await fetchBoardSprintsFromDb(db, boardId, acc, viewer);
  const found = all.find((s) => s.id === sprintId);
  if (!found) throw Object.assign(new Error('Спринт не найден'), { status: 404 });
  return found;
}

async function ensureBoardRecordsAndAssignInTx(
  c: Db,
  acc: number,
  boardId: number,
  sprintId: number,
  actorId: number,
  recordIds: readonly number[],
  viewer: Viewer | undefined,
  opts?: {
    decidedById: number | null;
    reason: string | null;
    displacedIds: readonly number[];
    visibility?: ReadScope;
    prelocked?: boolean;
  },
): Promise<number[]> {
  const uniqueIds = [...new Set(recordIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (uniqueIds.length === 0) return [];

  const checkParams: unknown[] = [acc, uniqueIds];
  const visibility = opts?.visibility ?? (viewer ? await readScopeOf(viewer) : undefined);
  const readScope = viewer ? recordReadScopeSql(viewer, checkParams, visibility) : '';
  const foundRes = await c.query<{ id: number | string }>(
    `SELECT r.id FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
      WHERE r.account_id = $1 AND r.deleted_at IS NULL AND r.id = ANY($2::bigint[]) ${readScope}
      ORDER BY r.id${opts?.prelocked ? '' : ' FOR UPDATE OF r'}`,
    checkParams,
  );
  if (foundRes.rows.length !== uniqueIds.length) {
    throw Object.assign(new Error('Задача не найдена'), { status: 404 });
  }

  if (viewer && !opts?.prelocked) {
    for (const recId of uniqueIds) await assertMayChangeTask(recId, actorId);
  }

  const placedRes = await c.query<{ recordId: number | string }>(
    `SELECT record_id AS "recordId" FROM record_locations
      WHERE account_id = $1 AND board_id = $2 AND record_id = ANY($3::bigint[])`,
    [acc, boardId, uniqueIds],
  );
  const placedSet = new Set(placedRes.rows.map((r) => Number(r.recordId)));
  const missingOnBoard = uniqueIds.filter((id) => !placedSet.has(id));

  if (missingOnBoard.length > 0) {
    const colRow = (await c.query<{ id: number | string }>(
      `SELECT id FROM board_columns WHERE account_id = $1 AND board_id = $2
        ORDER BY (CASE WHEN stage = 'backlog' THEN 0 ELSE 1 END) ASC, position ASC, id ASC LIMIT 1`,
      [acc, boardId],
    )).rows[0];
    if (!colRow) throw Object.assign(new Error('На доске нет колонок для размещения задачи'), { status: 400 });
    const defaultColId = Number(colRow.id);
    for (const recId of missingOnBoard) {
      const hasPrimary = Boolean((await c.query(
        'SELECT 1 FROM record_locations WHERE record_id = $1 AND is_primary LIMIT 1',
        [recId],
      )).rowCount);
      await c.query(
        `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
         VALUES ($1, $2, $3, $4, 0, $5) ON CONFLICT (record_id, board_id) DO NOTHING`,
        [acc, recId, boardId, defaultColId, !hasPrimary],
      );
    }
  }

  // Перенос карточки из другого открытого (planned/active) спринта этой доски
  // заменяет открытое назначение, не трогая историю закрытых спринтов.
  await c.query(
    `DELETE FROM dev_sprint_records sr USING dev_board_sprints s
      WHERE sr.sprint_id = s.id AND sr.account_id = $1 AND s.account_id = $1
        AND s.board_id = $2 AND s.state IN ('planned', 'active')
        AND sr.sprint_id <> $3 AND sr.record_id = ANY($4::bigint[])`,
    [acc, boardId, sprintId, uniqueIds],
  );
  const inserted = await c.query<{ recordId: number | string }>(
    `INSERT INTO dev_sprint_records (account_id, sprint_id, record_id, added_by, decided_by, unplanned_reason, displaced_record_ids)
     SELECT $1, $2, unnest($3::bigint[]), $4, $5, $6, $7::bigint[]
     ON CONFLICT (sprint_id, record_id) DO NOTHING
     RETURNING record_id AS "recordId"`,
    [
      acc,
      sprintId,
      uniqueIds,
      actorId,
      opts?.decidedById ?? null,
      opts?.reason ?? null,
      opts ? [...opts.displacedIds] : [],
    ],
  );
  return inserted.rows.map((r) => Number(r.recordId));
}

export async function listBoardSprints(boardId: number, viewer?: Viewer): Promise<BoardSprint[]> {
  const acc = await accountId();
  await loadBoardHead(boardId, acc, viewer, { requireManage: false, requireWritable: false });
  return fetchBoardSprintsFromDb(pool, boardId, acc, viewer);
}

export async function createBoardSprint(
  boardId: number,
  actorId: number,
  input: CreateBoardSprintInput,
  viewer?: Viewer,
): Promise<BoardSprint> {
  const acc = await accountId();
  await loadBoardHead(boardId, acc, viewer, { requireManage: true, requireWritable: true });

  const name = validateSprintName(input.name);
  const goal = withoutEmoji(input.goal ?? '');
  if (goal.length > 2000) throw Object.assign(new Error('Цель спринта слишком длинная (максимум 2000 символов)'), { status: 400 });
  const startsOn = normalizeOptionalDay(input.startsOn, 'начало');
  const endsOn = normalizeOptionalDay(input.endsOn, 'окончание');
  assertDateRange(startsOn, endsOn);
  const capacity = normalizeCapacity(input.capacity);

  const sprintId = await tx(async (c) => {
    const inserted = (await c.query<{ id: number | string }>(
      `INSERT INTO dev_board_sprints (account_id, board_id, name, goal, starts_on, ends_on, state, created_by, capacity)
       VALUES ($1, $2, $3, $4, $5, $6, 'planned', $7, $8) RETURNING id`,
      [acc, boardId, name, goal, startsOn, endsOn, actorId, capacity],
    )).rows[0]!;
    const newId = Number(inserted.id);
    if (input.recordIds && input.recordIds.length > 0) {
      await ensureBoardRecordsAndAssignInTx(c, acc, boardId, newId, actorId, input.recordIds, viewer);
    }
    return newId;
  });

  return getSprintOrThrow(pool, boardId, sprintId, acc, viewer);
}

export async function updateBoardSprint(
  boardId: number,
  sprintId: number,
  _actorId: number,
  patch: UpdateBoardSprintPatch,
  viewer?: Viewer,
): Promise<BoardSprint> {
  const acc = await accountId();
  await loadBoardHead(boardId, acc, viewer, { requireManage: true, requireWritable: true });

  const existing = (await pool.query<{
    id: number | string;
    name: string;
    goal: string;
    startsOn: string | null;
    endsOn: string | null;
    capacity: number | null;
    retrospective: string;
    state: BoardSprintState;
  }>(
    `SELECT id, name, goal, to_char(starts_on, 'YYYY-MM-DD') AS "startsOn",
            to_char(ends_on, 'YYYY-MM-DD') AS "endsOn", capacity::float8 AS capacity, retrospective, state
       FROM dev_board_sprints WHERE id = $1 AND board_id = $2 AND account_id = $3`,
    [sprintId, boardId, acc],
  )).rows[0];
  if (!existing) throw Object.assign(new Error('Спринт не найден'), { status: 404 });

  const nextName = patch.name !== undefined ? validateSprintName(patch.name) : existing.name;
  const nextGoal = patch.goal !== undefined ? withoutEmoji(patch.goal ?? '') : existing.goal;
  if (nextGoal.length > 2000) throw Object.assign(new Error('Цель спринта слишком длинная (максимум 2000 символов)'), { status: 400 });
  const nextStartsOn = patch.startsOn !== undefined ? normalizeOptionalDay(patch.startsOn, 'начало') : existing.startsOn;
  const nextEndsOn = patch.endsOn !== undefined ? normalizeOptionalDay(patch.endsOn, 'окончание') : existing.endsOn;
  assertDateRange(nextStartsOn, nextEndsOn);
  const nextCapacity = patch.capacity !== undefined ? normalizeCapacity(patch.capacity) : existing.capacity;
  if (existing.state === 'active') {
    assertSprintNotEmptied(existing, { startsOn: nextStartsOn, endsOn: nextEndsOn, goal: nextGoal, capacity: nextCapacity });
  }
  const nextRetro = patch.retrospective !== undefined ? (patch.retrospective ?? '').trim() : existing.retrospective;
  if (nextRetro.length > 10000) throw Object.assign(new Error('Текст ретроспективы слишком длинный'), { status: 400 });

  await pool.query(
    `UPDATE dev_board_sprints
        SET name = $4, goal = $5, starts_on = $6, ends_on = $7, retrospective = $8, capacity = $9, updated_at = now()
      WHERE id = $1 AND board_id = $2 AND account_id = $3`,
    [sprintId, boardId, acc, nextName, nextGoal, nextStartsOn, nextEndsOn, nextRetro, nextCapacity],
  );
  return getSprintOrThrow(pool, boardId, sprintId, acc, viewer);
}

export async function startBoardSprint(boardId: number, sprintId: number, _actorId: number, viewer?: Viewer): Promise<BoardSprint> {
  const acc = await accountId();
  await loadBoardHead(boardId, acc, viewer, { requireManage: true, requireWritable: true });

  try {
    await tx(async (c) => {
      await c.query('SELECT id FROM boards WHERE id = $1 AND account_id = $2 FOR UPDATE', [boardId, acc]);
      const target = (await c.query<{
        id: number | string;
        state: BoardSprintState;
        startsOn: string | null;
        endsOn: string | null;
        goal: string | null;
        capacity: number | null;
      }>(
        `SELECT id, state, to_char(starts_on, 'YYYY-MM-DD') AS "startsOn",
                to_char(ends_on, 'YYYY-MM-DD') AS "endsOn", goal, capacity::float8 AS capacity
           FROM dev_board_sprints WHERE id = $1 AND board_id = $2 AND account_id = $3 FOR UPDATE`,
        [sprintId, boardId, acc],
      )).rows[0];
      if (!target) throw Object.assign(new Error('Спринт не найден'), { status: 404 });
      if (target.state === 'closed') throw Object.assign(new Error('Завершённый спринт нельзя запустить повторно'), { status: 400 });
      if (target.state === 'active') throw Object.assign(new Error('Спринт уже активен'), { status: 409, code: 'sprint_already_active' });

      const activeOther = await c.query(
        'SELECT id FROM dev_board_sprints WHERE account_id = $1 AND board_id = $2 AND state = \'active\' AND id <> $3 LIMIT 1',
        [acc, boardId, sprintId],
      );
      if ((activeOther.rowCount ?? 0) > 0) {
        throw Object.assign(new Error(ACTIVE_CONFLICT_MESSAGE), { status: 409, code: 'active_sprint_exists' });
      }
      assertSprintReady(target);
      await c.query(
        `UPDATE dev_board_sprints SET state = 'active', started_at = now(), updated_at = now()
          WHERE id = $1 AND board_id = $2 AND account_id = $3`,
        [sprintId, boardId, acc],
      );
    });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      throw Object.assign(new Error(ACTIVE_CONFLICT_MESSAGE), { status: 409, code: 'active_sprint_exists' });
    }
    throw err;
  }
  return getSprintOrThrow(pool, boardId, sprintId, acc, viewer);
}

export async function assignRecordsToSprint(
  boardId: number,
  sprintId: number,
  actorId: number,
  recordIds: readonly number[],
  viewer?: Viewer,
  opts?: AssignSprintRecordsOptions,
): Promise<BoardSprint> {
  const acc = await accountId();
  await loadBoardHead(boardId, acc, viewer, { requireManage: false, requireWritable: true });
  const uniqueIds = [...new Set(recordIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  const rawDisplacedIds = [
    ...new Set((opts?.displacedRecordIds ?? []).map(Number).filter((id) => Number.isInteger(id) && id > 0)),
  ];
  const allTouchedIds = [...new Set([...uniqueIds, ...rawDisplacedIds])].sort((a, b) => a - b);

  // Права на изменение и видимость проверяем ДО транзакции, чтобы не держать блокировки во время запросов в pool.
  const visibility = viewer ? await readScopeOf(viewer) : undefined;
  if (viewer) {
    for (const recId of allTouchedIds) await assertMayChangeTask(recId, actorId);
  }

  await tx(async (c) => {
    // Записи блокируем в возрастающем порядке id ДО dev_board_sprints — тот же порядок, что в closeBoardSprint.
    if (allTouchedIds.length > 0) {
      await c.query(
        'SELECT id FROM records WHERE account_id = $1 AND id = ANY($2::bigint[]) ORDER BY id FOR UPDATE',
        [acc, allTouchedIds],
      );
    }
    const sprint = (await c.query<{ id: number | string; name: string; state: BoardSprintState }>(
      'SELECT id, name, state FROM dev_board_sprints WHERE id = $1 AND board_id = $2 AND account_id = $3 FOR UPDATE',
      [sprintId, boardId, acc],
    )).rows[0];
    if (!sprint) throw Object.assign(new Error('Спринт не найден'), { status: 404 });
    if (sprint.state === 'closed') {
      throw Object.assign(new Error('Нельзя добавлять задачи в завершённый спринт — его итог уже зафиксирован'), { status: 400 });
    }
    const unplanned = normalizeUnplannedOptions(uniqueIds, opts, sprint.state);

    let decidedById: number | null = null;
    let decidedByName: string | null = null;
    let displacedIds: number[] = [];

    if (sprint.state === 'active') {
      decidedById = unplanned.decidedBy ?? actorId;
      const decider = (await c.query<{ id: number | string; name: string }>(
        `SELECT u.id, ${displayNameSql('u')} AS name FROM users u
          WHERE u.id = $1 AND u.account_id = $2
            ${unplanned.decidedBy != null ? "AND u.status = 'active' AND u.kind <> 'client' AND u.type = 'user'" : ''}`,
        [decidedById, acc],
      )).rows[0];
      if (!decider && unplanned.decidedBy != null) {
        throw Object.assign(new Error('Указанный сотрудник не найден'), { status: 400 });
      }
      decidedByName = decider?.name ?? null;

      if (unplanned.displacedIds.length > 0) {
        const dispParams: unknown[] = [acc, sprintId, unplanned.displacedIds];
        const readScope = viewer ? recordReadScopeSql(viewer, dispParams, visibility) : '';
        const dispRes = await c.query<{ id: number | string }>(
          `SELECT r.id FROM dev_sprint_records sr
             JOIN records r ON r.id = sr.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
            WHERE sr.account_id = $1 AND sr.sprint_id = $2 AND sr.record_id = ANY($3::bigint[]) ${readScope}
            ORDER BY r.id`,
          dispParams,
        );
        if (dispRes.rows.length !== unplanned.displacedIds.length) {
          throw Object.assign(new Error('Вытесняемая задача не найдена в этом спринте'), { status: 400 });
        }
        displacedIds = unplanned.displacedIds;
      }
    }

    const insertedIds = await ensureBoardRecordsAndAssignInTx(
      c,
      acc,
      boardId,
      sprintId,
      actorId,
      uniqueIds,
      viewer,
      {
        decidedById: sprint.state === 'active' ? decidedById : null,
        reason: sprint.state === 'active' ? unplanned.reason : null,
        displacedIds: sprint.state === 'active' ? displacedIds : [],
        visibility,
        prelocked: true,
      },
    );

    if (sprint.state === 'active' && insertedIds.length > 0) {
      if (displacedIds.length > 0) {
        await c.query(
          `DELETE FROM dev_sprint_records
            WHERE account_id = $1 AND sprint_id = $2 AND record_id = ANY($3::bigint[])`,
          [acc, sprintId, displacedIds],
        );
      }
      const keyOf = taskKeyFormatter(await projectKeysOfRecords([...insertedIds, ...displacedIds], acc, c));
      const displacedKeys = displacedIds.map((id) => keyOf(id));
      const addedKeys = insertedIds.map((id) => keyOf(id));
      const parts = [
        decidedByName ? `решил ${decidedByName}` : null,
        displacedKeys.length ? `вытеснила ${displacedKeys.join(', ')}` : null,
        unplanned.reason ? `причина: ${unplanned.reason}` : null,
      ].filter(Boolean);
      const addedText = `добавлена в спринт «${sprint.name}» вне плана${parts.length ? ` (${parts.join('; ')})` : ''}`;
      const addedPayload = JSON.stringify({
        kind: 'sprint_unplanned',
        action: 'added',
        sprintId,
        sprintName: sprint.name,
        decidedBy: decidedById,
        reason: unplanned.reason,
        displacedRecordIds: displacedIds,
      });
      for (const recId of insertedIds) {
        await c.query(
          `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'system', $3, $4::jsonb)`,
          [recId, actorId, addedText, addedPayload],
        );
      }
      if (displacedIds.length > 0) {
        const displacedText = `вытеснена из спринта «${sprint.name}» задачей вне плана ${addedKeys.join(', ')}`
          + `${decidedByName ? ` (решил ${decidedByName})` : ''}`;
        const displacedPayload = JSON.stringify({
          kind: 'sprint_unplanned',
          action: 'displaced',
          sprintId,
          sprintName: sprint.name,
          decidedBy: decidedById,
          byRecordIds: insertedIds,
          reason: unplanned.reason,
        });
        for (const did of displacedIds) {
          await c.query(
            `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'system', $3, $4::jsonb)`,
            [did, actorId, displacedText, displacedPayload],
          );
        }
      }
    }
  });
  return getSprintOrThrow(pool, boardId, sprintId, acc, viewer);
}

export async function removeRecordsFromSprint(
  boardId: number,
  sprintId: number,
  actorId: number,
  recordIds: readonly number[],
  viewer?: Viewer,
): Promise<BoardSprint> {
  const acc = await accountId();
  await loadBoardHead(boardId, acc, viewer, { requireManage: false, requireWritable: true });
  const uniqueIds = [...new Set(recordIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (viewer) {
    for (const recId of uniqueIds) await assertMayChangeTask(recId, actorId);
  }

  await tx(async (c) => {
    const sprint = (await c.query<{ id: number | string; state: BoardSprintState }>(
      'SELECT id, state FROM dev_board_sprints WHERE id = $1 AND board_id = $2 AND account_id = $3 FOR UPDATE',
      [sprintId, boardId, acc],
    )).rows[0];
    if (!sprint) throw Object.assign(new Error('Спринт не найден'), { status: 404 });
    if (sprint.state === 'closed') {
      throw Object.assign(new Error('Нельзя убирать задачи из завершённого спринта — его итог уже зафиксирован'), { status: 400 });
    }
    if (uniqueIds.length > 0) {
      await c.query(
        'DELETE FROM dev_sprint_records WHERE account_id = $1 AND sprint_id = $2 AND record_id = ANY($3::bigint[])',
        [acc, sprintId, uniqueIds],
      );
    }
  });
  return getSprintOrThrow(pool, boardId, sprintId, acc, viewer);
}

export async function closeBoardSprint(
  boardId: number,
  sprintId: number,
  actorId: number,
  opts: CloseBoardSprintOptions = {},
  viewer?: Viewer,
): Promise<ClosedBoardSprint> {
  const acc = await accountId();
  await loadBoardHead(boardId, acc, viewer, { requireManage: true, requireWritable: true });
  const carryTo: SprintCarryTo = opts.carryTo ?? 'backlog';

  // Карточку двигает и статус меняет только тот, кто вправе менять саму задачу.
  if (viewer) await assertMayDrop(opts.decisions, viewer);
  const changeable = viewer ? await changeableIds(opts.decisions, viewer) : new Set<number>();

  const carryTargetSprintId = await tx(async (c) => {
    // Записи раньше доски — тот же порядок, что у переноса карточки: иначе двое запрут друг друга.
    if (opts.decisions?.length) {
      await c.query('SELECT id FROM records WHERE account_id = $1 AND id = ANY($2::bigint[]) ORDER BY id FOR UPDATE',
        [acc, opts.decisions.map((d) => d.recordId)]);
    }
    await c.query('SELECT id FROM boards WHERE id = $1 AND account_id = $2 FOR UPDATE', [boardId, acc]);
    const sprint = (await c.query<{ id: number | string; name: string; state: BoardSprintState; retrospective: string }>(
      'SELECT id, name, state, retrospective FROM dev_board_sprints WHERE id = $1 AND board_id = $2 AND account_id = $3 FOR UPDATE',
      [sprintId, boardId, acc],
    )).rows[0];
    if (!sprint) throw Object.assign(new Error('Спринт не найден'), { status: 404 });
    if (sprint.state === 'closed') throw Object.assign(new Error('Спринт уже завершён'), { status: 400 });

    const recordsRes = await c.query<{
      id: number | string;
      statusKey: string | null;
      statusActive: boolean | null;
      columnStage: string | null;
      estimate: number | string | null;
    }>(
      `SELECT r.id, st.key AS "statusKey", st.active AS "statusActive",
              bc.stage AS "columnStage", ${estimateSql()} AS estimate
         FROM dev_sprint_records sr
         JOIN records r ON r.id = sr.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
         LEFT JOIN statuses st ON st.id = r.status_id
         JOIN record_locations rl ON rl.account_id = $1 AND rl.board_id = $2 AND rl.record_id = r.id
         LEFT JOIN board_columns bc ON bc.id = rl.column_id AND bc.account_id = $1
        WHERE sr.account_id = $1 AND sr.sprint_id = $3 ORDER BY sr.added_at ASC, r.id ASC`,
      [acc, boardId, sprintId],
    );

    const completedRecordIds: number[] = [];
    const incompleteRecordIds: number[] = [];
    let totalEstimate = 0;
    let completedEstimate = 0;
    for (const rec of recordsRes.rows) {
      const recId = Number(rec.id);
      const pts = rec.estimate == null || !Number.isFinite(Number(rec.estimate)) ? 0 : Number(rec.estimate);
      totalEstimate += pts;
      if (isSprintRecordDone(rec)) {
        completedRecordIds.push(recId);
        completedEstimate += pts;
      } else if (isSprintRecordIncomplete(rec)) {
        incompleteRecordIds.push(recId);
      }
    }

    const decisions = resolveDecisions(incompleteRecordIds, opts.decisions, carryTo);
    const idsOf = (to: SprintTaskDecision['to']): number[] => decisions.filter((d) => d.to === to).map((d) => d.recordId);
    const toSprintIds = idsOf('sprint');

    let resolvedTargetId: number | null = null;
    if (carryTo === 'next_sprint') {
      if (opts.targetSprintId != null) {
        if (opts.targetSprintId === sprintId) throw Object.assign(new Error('Нельзя перенести задачи в завершаемый спринт'), { status: 400 });
        const target = (await c.query<{ id: number | string; state: BoardSprintState }>(
          'SELECT id, state FROM dev_board_sprints WHERE id = $1 AND board_id = $2 AND account_id = $3',
          [opts.targetSprintId, boardId, acc],
        )).rows[0];
        if (!target) throw Object.assign(new Error('Целевой спринт для переноса не найден'), { status: 404 });
        if (target.state === 'closed') throw Object.assign(new Error('Нельзя перенести задачи в завершённый спринт'), { status: 400 });
        resolvedTargetId = Number(target.id);
      } else {
        const earliestPlanned = (await c.query<{ id: number | string }>(
          `SELECT id FROM dev_board_sprints WHERE account_id = $1 AND board_id = $2 AND state = 'planned' AND id <> $3
            ORDER BY starts_on ASC NULLS LAST, id ASC LIMIT 1`,
          [acc, boardId, sprintId],
        )).rows[0];
        if (earliestPlanned) resolvedTargetId = Number(earliestPlanned.id);
        else if (toSprintIds.length > 0) {
          throw Object.assign(
            new Error('На доске нет запланированного спринта для переноса — создайте новый спринт или оставьте задачи в бэклоге'),
            { status: 400 },
          );
        }
      }
    } else if (carryTo === 'new_sprint' && (toSprintIds.length > 0 || !opts.decisions)) {
      const createdName = validateSprintName((opts.newSprintName ?? '').trim() || nextAutoSprintName(sprint.name));
      const inserted = (await c.query<{ id: number | string }>(
        `INSERT INTO dev_board_sprints (account_id, board_id, name, goal, state, created_by)
         VALUES ($1, $2, $3, '', 'planned', $4) RETURNING id`,
        [acc, boardId, createdName, actorId],
      )).rows[0]!;
      resolvedTargetId = Number(inserted.id);
    }

    if (resolvedTargetId != null && toSprintIds.length > 0) {
      await c.query(
        `DELETE FROM dev_sprint_records sr USING dev_board_sprints s
          WHERE sr.sprint_id = s.id AND sr.account_id = $1 AND s.account_id = $1
            AND s.board_id = $2 AND s.state IN ('planned', 'active')
            AND sr.sprint_id <> $3 AND sr.sprint_id <> $4 AND sr.record_id = ANY($5::bigint[])`,
        [acc, boardId, sprintId, resolvedTargetId, toSprintIds],
      );
      await c.query(
        `INSERT INTO dev_sprint_records (account_id, sprint_id, record_id, added_by)
         SELECT $1, $2, unnest($3::bigint[]), $4 ON CONFLICT (sprint_id, record_id) DO NOTHING`,
        [acc, resolvedTargetId, toSprintIds, actorId],
      );
    }

    if (viewer && opts.decisions) {
      // Записанная в другой запланированный спринт задача из «в бэклог» и «не делаем» уходит и оттуда.
      await c.query(
        `DELETE FROM dev_sprint_records sr USING dev_board_sprints s
          WHERE sr.sprint_id = s.id AND sr.account_id = $1 AND s.account_id = $1 AND s.board_id = $2
            AND s.state = 'planned' AND sr.sprint_id <> $3 AND sr.record_id = ANY($4::bigint[])`,
        [acc, boardId, sprintId, [...idsOf('backlog'), ...idsOf('drop')]],
      );
      const agreed = new Set(opts.decisions.filter((d) => d.closeChildren).map((d) => d.recordId));
      for (const d of decisions) {
        if (d.to === 'drop') await dropFromSprint(c, d, sprint.name, agreed.has(d.recordId), viewer);
      }
      await returnToQueue(c, acc, boardId, idsOf('backlog').filter((id) => changeable.has(id)), sprint.name, viewer);
    }

    const carriedRecordIds = resolvedTargetId != null ? toSprintIds : [];
    const snapshot: BoardSprintSummarySnapshot = {
      totalTasks: recordsRes.rows.length,
      completedTasks: completedRecordIds.length,
      incompleteTasks: incompleteRecordIds.length,
      carriedOverTasks: carriedRecordIds.length,
      carryTargetSprintId: resolvedTargetId,
      completedEstimate,
      totalEstimate,
      completedRecordIds,
      carriedRecordIds,
      decisions,
    };

    const nextRetro = opts.retrospective !== undefined ? (opts.retrospective ?? '').trim() : sprint.retrospective;
    if (nextRetro.length > 10000) throw Object.assign(new Error('Текст ретроспективы слишком длинный'), { status: 400 });

    await c.query(
      `UPDATE dev_board_sprints
          SET state = 'closed', closed_at = now(), goal_achieved = $4,
              retrospective = $5, summary = $6::jsonb, updated_at = now()
        WHERE id = $1 AND board_id = $2 AND account_id = $3`,
      [sprintId, boardId, acc, opts.goalAchieved === undefined ? null : opts.goalAchieved, nextRetro, JSON.stringify(snapshot)],
    );
    return resolvedTargetId;
  });

  const all = await fetchBoardSprintsFromDb(pool, boardId, acc, viewer);
  const closed = all.find((s) => s.id === sprintId);
  if (!closed) throw Object.assign(new Error('Спринт не найден'), { status: 404 });
  const carryTargetSprint = carryTargetSprintId != null ? (all.find((s) => s.id === carryTargetSprintId) ?? null) : null;
  return { ...closed, state: 'closed', summary: closed.summary as BoardSprintSummarySnapshot, carryTargetSprint };
}
