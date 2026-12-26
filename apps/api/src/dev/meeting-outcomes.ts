// Совещания разработки: повестка по направлениям, решения и поручения,
// которые становятся задачами в «Разборе» или записями журнала решений (ADR) (GitLab #436).
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can } from '../permissions.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import {
  assertMayChangeTask,
  createRecord,
  isRecordAuditor,
  recordReadScopeSql,
  recordVisibleTo,
  type Viewer,
} from '../records.js';
import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import { displayNameSql } from '../user-name.js';
import { createDevDecision, type DevDecisionItem } from './decisions.js';
import { httpError } from './intake-common.js';
import { assertProjectAccess, readScopeForRecords, readScopeOf } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { visibleProjectTitles } from './visible-projects.js';

export const MEETING_AGENDA_DOMAINS = ['project', 'sales', 'support'] as const;
export type MeetingAgendaDomain = (typeof MEETING_AGENDA_DOMAINS)[number];

export const MEETING_OUTCOME_KINDS = ['action_item', 'decision'] as const;
export type MeetingOutcomeKind = (typeof MEETING_OUTCOME_KINDS)[number];

export const MAX_MEETING_TITLE_LEN = 300;
export const MAX_MEETING_NOTES_LEN = 10000;

export interface MeetingAgendaItem {
  id: number;
  meetingRecordId: number;
  meetingTitle?: string;
  meetingStartAt?: string | null;
  domain: MeetingAgendaDomain;
  projectId: number | null;
  projectName: string | null;
  title: string;
  notes: string;
  position: number;
  createdAt: string;
}

export interface MeetingOutcomeLinkedRecord {
  id: number;
  key: string;
  title: string;
  statusName: string | null;
  closed: boolean;
}

export interface MeetingOutcomeLinkedDecision {
  id: number;
  projectId: number;
  number: number;
  title: string;
  status: string;
}

export interface MeetingOutcomeItem {
  id: number;
  meetingRecordId: number;
  meetingTitle?: string;
  meetingStartAt?: string | null;
  agendaItemId: number | null;
  domain: MeetingAgendaDomain;
  kind: MeetingOutcomeKind;
  projectId: number | null;
  projectName: string | null;
  title: string;
  assigneeId: number | null;
  assigneeName: string | null;
  dueAt: string | null;
  createdRecordId: number | null;
  createdRecord: MeetingOutcomeLinkedRecord | null;
  createdDecisionId: number | null;
  createdDecision: MeetingOutcomeLinkedDecision | null;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
}

export interface MeetingOutcomesBundle {
  meetingRecordId: number;
  agendaItems: MeetingAgendaItem[];
  groupedAgenda: Record<MeetingAgendaDomain, MeetingAgendaItem[]>;
  outcomes: MeetingOutcomeItem[];
  canManage: boolean;
  canPromoteTask: boolean;
  canPromoteDecision: boolean;
}

export interface ProjectMeetingItemsResult {
  projectId: number;
  agendaItems: MeetingAgendaItem[];
  actionItems: MeetingOutcomeItem[];
  decisions: MeetingOutcomeItem[];
  canPromoteTask: boolean;
  canPromoteDecision: boolean;
}

export interface CreateAgendaItemInput {
  domain?: MeetingAgendaDomain;
  projectId?: number | null;
  title: string;
  notes?: string;
  position?: number;
}

export interface UpdateAgendaItemInput {
  domain?: MeetingAgendaDomain;
  projectId?: number | null;
  title?: string;
  notes?: string;
  position?: number;
}

export interface CreateOutcomeInput {
  agendaItemId?: number | null;
  kind: MeetingOutcomeKind;
  projectId?: number | null;
  title: string;
  assigneeId?: number | null;
  dueAt?: string | null;
}

export interface UpdateOutcomeInput {
  agendaItemId?: number | null;
  kind?: MeetingOutcomeKind;
  projectId?: number | null;
  title?: string;
  assigneeId?: number | null;
  dueAt?: string | null;
}

interface RawAgendaRow {
  id: string;
  meetingRecordId: string;
  meetingTitle?: string | null;
  meetingStartAt?: Date | string | null;
  domain: MeetingAgendaDomain;
  projectId: string | null;
  title: string;
  notes: string;
  position: number;
  createdAt: Date | string;
}

interface RawOutcomeRow {
  id: string;
  meetingRecordId: string;
  meetingTitle?: string | null;
  meetingStartAt?: Date | string | null;
  agendaItemId: string | null;
  agendaDomain: MeetingAgendaDomain | null;
  agendaProjectId: string | null;
  agendaNotes?: string | null;
  kind: MeetingOutcomeKind;
  projectId: string | null;
  meetingProjectId?: string | null;
  title: string;
  assigneeId: string | null;
  assigneeName: string | null;
  dueAt: Date | string | null;
  createdRecordId: string | null;
  createdDecisionId: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: Date | string;
}

class OutcomeTaskAlreadyLinkedError extends Error {
  constructor(readonly existingRecordId: number) {
    super('outcome_task_already_linked');
  }
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) {
    throw httpError(403, 'Материалы совещаний доступны только сотрудникам');
  }
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function toNullableIso(v: Date | string | null | undefined): string | null {
  if (v == null || v === '') return null;
  const parsed = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(parsed.getTime())) throw httpError(400, 'Некорректная дата срока');
  return parsed.toISOString();
}

async function assertMeetingVisible(acc: number, meetingRecordId: number, viewer: Viewer): Promise<{ id: number; title: string; projectId: number | null }> {
  const visible = await recordVisibleTo(meetingRecordId, viewer);
  if (!visible) throw httpError(404, 'Совещание не найдено');
  const row = (await pool.query<{ id: string; title: string; projectId: string | null }>(
    `SELECT r.id, r.title, r.project_id AS "projectId"
       FROM records r
      WHERE r.account_id = $1 AND r.id = $2 AND r.deleted_at IS NULL`,
    [acc, meetingRecordId],
  )).rows[0];
  if (!row) throw httpError(404, 'Совещание не найдено');
  return {
    id: Number(row.id),
    title: row.title,
    projectId: row.projectId != null ? Number(row.projectId) : null,
  };
}

async function computeCanManageMeeting(meetingRecordId: number, viewer: Viewer): Promise<boolean> {
  if (viewer.isStaff === false) return false;
  if (await isRecordAuditor(meetingRecordId, viewer.userId)) return false;
  const [canEditMeeting, canEditTask] = await Promise.all([
    can('meeting', viewer.role, 'edit'),
    can('task', viewer.role, 'edit'),
  ]);
  return canEditMeeting || canEditTask;
}

async function assertCanManageMeeting(meetingRecordId: number, viewer: Viewer): Promise<void> {
  if (!(await computeCanManageMeeting(meetingRecordId, viewer))) {
    throw httpError(403, 'Недостаточно прав для изменения повестки и итогов совещания');
  }
}

async function assertUserInAccountIfSet(acc: number, userId: number | null | undefined, db: Db = pool): Promise<void> {
  if (userId == null) return;
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM users WHERE account_id = $1 AND id = $2`,
    [acc, userId],
  );
  if (!rows.length) throw httpError(400, 'Указанный исполнитель не найден');
}

async function assertAgendaBelongsToMeeting(
  acc: number,
  meetingRecordId: number,
  agendaItemId: number | null | undefined,
  db: Db = pool,
): Promise<{ projectId: number | null } | null> {
  if (agendaItemId == null) return null;
  const { rows } = await db.query<{ id: string; project_id: string | null }>(
    `SELECT id, project_id FROM meeting_agenda_items
      WHERE account_id = $1 AND id = $2 AND meeting_record_id = $3`,
    [acc, agendaItemId, meetingRecordId],
  );
  if (!rows.length) throw httpError(400, 'Пункт повестки не относится к этому совещанию');
  return { projectId: rows[0]!.project_id != null ? Number(rows[0]!.project_id) : null };
}

const SELECT_AGENDA_SQL = `
  SELECT a.id,
         a.meeting_record_id AS "meetingRecordId",
         a.domain,
         a.project_id AS "projectId",
         a.title,
         a.notes,
         a.position,
         a.created_at AS "createdAt"
    FROM meeting_agenda_items a
`;

const SELECT_OUTCOME_SQL = `
  SELECT o.id,
         o.meeting_record_id AS "meetingRecordId",
         o.agenda_item_id AS "agendaItemId",
         a.domain AS "agendaDomain",
         a.project_id AS "agendaProjectId",
         a.notes AS "agendaNotes",
         o.kind,
         o.project_id AS "projectId",
         m.project_id AS "meetingProjectId",
         m.title AS "meetingTitle",
         m.start_at AS "meetingStartAt",
         o.title,
         o.assignee_id AS "assigneeId",
         ${displayNameSql('au')} AS "assigneeName",
         o.due_at AS "dueAt",
         o.created_record_id AS "createdRecordId",
         o.created_decision_id AS "createdDecisionId",
         o.created_by AS "createdBy",
         ${displayNameSql('cu')} AS "createdByName",
         o.created_at AS "createdAt"
    FROM meeting_outcomes o
    LEFT JOIN meeting_agenda_items a ON a.id = o.agenda_item_id AND a.account_id = o.account_id
    LEFT JOIN records m ON m.id = o.meeting_record_id AND m.account_id = o.account_id
    LEFT JOIN users au ON au.id = o.assignee_id AND au.account_id = o.account_id
    LEFT JOIN users cu ON cu.id = o.created_by AND cu.account_id = o.account_id
`;

async function enrichAgendaRows(
  viewer: Viewer,
  rows: readonly RawAgendaRow[],
): Promise<MeetingAgendaItem[]> {
  if (!rows.length) return [];
  const projectIds = [...new Set(rows.flatMap((r) => (r.projectId ? [Number(r.projectId)] : [])))];
  const projectTitles = projectIds.length ? await visibleProjectTitles(viewer, projectIds) : new Map<number, string>();

  return rows.map((r) => {
    const pid = r.projectId != null ? Number(r.projectId) : null;
    const visiblePid = pid != null && projectTitles.has(pid) ? pid : null;
    return {
      id: Number(r.id),
      meetingRecordId: Number(r.meetingRecordId),
      ...(r.meetingTitle !== undefined ? { meetingTitle: r.meetingTitle ?? undefined } : {}),
      ...(r.meetingStartAt !== undefined ? { meetingStartAt: r.meetingStartAt ? toIso(r.meetingStartAt) : null } : {}),
      domain: r.domain,
      projectId: visiblePid,
      projectName: visiblePid != null ? projectTitles.get(visiblePid) ?? null : null,
      title: r.title,
      notes: r.notes,
      position: Number(r.position ?? 0),
      createdAt: toIso(r.createdAt),
    };
  });
}

async function enrichOutcomeRows(
  acc: number,
  viewer: Viewer,
  rows: readonly RawOutcomeRow[],
): Promise<MeetingOutcomeItem[]> {
  if (!rows.length) return [];

  const projectIds = [...new Set(rows.flatMap((r) => {
    const pid = r.projectId ?? r.agendaProjectId;
    return pid ? [Number(pid)] : [];
  }))];
  const recordIds = [...new Set(rows.flatMap((r) => (r.createdRecordId ? [Number(r.createdRecordId)] : [])))];
  const decisionIds = [...new Set(rows.flatMap((r) => (r.createdDecisionId ? [Number(r.createdDecisionId)] : [])))];

  const [projectTitles, recordMap, decisionMap] = await Promise.all([
    projectIds.length ? visibleProjectTitles(viewer, projectIds) : Promise.resolve(new Map<number, string>()),
    (async () => {
      const map = new Map<number, MeetingOutcomeLinkedRecord>();
      if (!recordIds.length) return map;
      const params: unknown[] = [acc, recordIds];
      const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, recordIds));
      const [recRes, keys] = await Promise.all([
        pool.query<{ id: string; title: string; statusName: string | null; closed: boolean }>(
          `SELECT r.id, r.title, s.name AS "statusName", NOT ${RECORD_OPEN_SQL} AS closed
             FROM records r
             LEFT JOIN statuses s ON s.id = r.status_id
            WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL} ${scope}`,
          params,
        ),
        projectKeysOfRecords(recordIds, acc),
      ]);
      const keyOf = taskKeyFormatter(keys);
      for (const r of recRes.rows) {
        const rid = Number(r.id);
        map.set(rid, {
          id: rid,
          key: keyOf(rid),
          title: r.title,
          statusName: r.statusName ?? null,
          closed: Boolean(r.closed),
        });
      }
      return map;
    })(),
    (async () => {
      const map = new Map<number, MeetingOutcomeLinkedDecision>();
      if (!decisionIds.length) return map;
      const { rows: decRows } = await pool.query<{
        id: string;
        projectId: string;
        number: number;
        title: string;
        status: string;
      }>(
        `SELECT id, project_id AS "projectId", number, title, status
           FROM dev_decisions
          WHERE account_id = $1 AND id = ANY($2::bigint[])`,
        [acc, decisionIds],
      );
      const decProjectIds = [...new Set(decRows.map((d) => Number(d.projectId)))];
      const decTitles = decProjectIds.length ? await visibleProjectTitles(viewer, decProjectIds) : new Map<number, string>();
      for (const d of decRows) {
        const pid = Number(d.projectId);
        if (!decTitles.has(pid)) continue;
        const did = Number(d.id);
        map.set(did, {
          id: did,
          projectId: pid,
          number: Number(d.number),
          title: d.title,
          status: d.status,
        });
      }
      return map;
    })(),
  ]);

  return rows.map((r) => {
    const rawPid = r.projectId != null ? Number(r.projectId) : (r.agendaProjectId != null ? Number(r.agendaProjectId) : null);
    const visiblePid = rawPid != null && projectTitles.has(rawPid) ? rawPid : null;
    const recId = r.createdRecordId != null ? Number(r.createdRecordId) : null;
    const decId = r.createdDecisionId != null ? Number(r.createdDecisionId) : null;
    const linkedRecord = recId != null ? recordMap.get(recId) ?? null : null;
    const linkedDecision = decId != null ? decisionMap.get(decId) ?? null : null;

    return {
      id: Number(r.id),
      meetingRecordId: Number(r.meetingRecordId),
      ...(r.meetingTitle !== undefined ? { meetingTitle: r.meetingTitle ?? undefined } : {}),
      ...(r.meetingStartAt !== undefined ? { meetingStartAt: r.meetingStartAt ? toIso(r.meetingStartAt) : null } : {}),
      agendaItemId: r.agendaItemId != null ? Number(r.agendaItemId) : null,
      domain: r.agendaDomain ?? 'project',
      kind: r.kind,
      projectId: visiblePid,
      projectName: visiblePid != null ? projectTitles.get(visiblePid) ?? null : null,
      title: r.title,
      assigneeId: r.assigneeId != null ? Number(r.assigneeId) : null,
      assigneeName: r.assigneeName ?? null,
      dueAt: r.dueAt ? toIso(r.dueAt) : null,
      createdRecordId: linkedRecord ? linkedRecord.id : null,
      createdRecord: linkedRecord,
      createdDecisionId: linkedDecision ? linkedDecision.id : null,
      createdDecision: linkedDecision,
      createdBy: r.createdBy != null ? Number(r.createdBy) : null,
      createdByName: r.createdByName ?? null,
      createdAt: toIso(r.createdAt),
    };
  });
}

async function readRawOutcome(acc: number, outcomeId: number, db: Db = pool): Promise<RawOutcomeRow | null> {
  const { rows } = await db.query<RawOutcomeRow>(
    `${SELECT_OUTCOME_SQL} WHERE o.account_id = $1 AND o.id = $2`,
    [acc, outcomeId],
  );
  return rows[0] ?? null;
}

/** Прочитать повестку (сгруппированную по project/sales/support) и итоги совещания. */
export async function listMeetingOutcomes(meetingRecordId: number, viewer: Viewer): Promise<MeetingOutcomesBundle> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    await assertMeetingVisible(acc, meetingRecordId, viewer);

    const [agendaRes, outcomesRes, canManage, canCreateTask] = await Promise.all([
      pool.query<RawAgendaRow>(
        `${SELECT_AGENDA_SQL}
          WHERE a.account_id = $1 AND a.meeting_record_id = $2
          ORDER BY a.domain ASC, a.position ASC, a.id ASC`,
        [acc, meetingRecordId],
      ),
      pool.query<RawOutcomeRow>(
        `${SELECT_OUTCOME_SQL}
          WHERE o.account_id = $1 AND o.meeting_record_id = $2
          ORDER BY o.id ASC`,
        [acc, meetingRecordId],
      ),
      computeCanManageMeeting(meetingRecordId, viewer),
      can('task', viewer.role, 'create'),
    ]);

    const [agendaItems, outcomes] = await Promise.all([
      enrichAgendaRows(viewer, agendaRes.rows),
      enrichOutcomeRows(acc, viewer, outcomesRes.rows),
    ]);

    const groupedAgenda: Record<MeetingAgendaDomain, MeetingAgendaItem[]> = {
      project: [],
      sales: [],
      support: [],
    };
    for (const item of agendaItems) {
      groupedAgenda[item.domain].push(item);
    }

    return {
      meetingRecordId,
      agendaItems,
      groupedAgenda,
      outcomes,
      canManage,
      canPromoteTask: canCreateTask,
      canPromoteDecision: canCreateTask,
    };
  });
}

/** Добавить пункт повестки совещания. */
export async function createMeetingAgendaItem(
  meetingRecordId: number,
  input: CreateAgendaItemInput,
  viewer: Viewer,
): Promise<MeetingAgendaItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    await assertMeetingVisible(acc, meetingRecordId, viewer);
    await assertCanManageMeeting(meetingRecordId, viewer);

    const title = input.title.trim();
    if (!title) throw httpError(400, 'Укажите тему пункта повестки');
    const domain: MeetingAgendaDomain = input.domain ?? 'project';
    const projectId = input.projectId ?? null;
    if (projectId != null) await assertProjectAccess(projectId, viewer);

    const posRes = await pool.query<{ nextPos: number }>(
      `SELECT (COALESCE(MAX(position), -1) + 1)::int AS "nextPos"
         FROM meeting_agenda_items
        WHERE account_id = $1 AND meeting_record_id = $2 AND domain = $3`,
      [acc, meetingRecordId, domain],
    );
    const position = input.position ?? Number(posRes.rows[0]?.nextPos ?? 0);

    const { rows } = await pool.query<RawAgendaRow>(
      `INSERT INTO meeting_agenda_items (
         account_id, meeting_record_id, domain, project_id, title, notes, position
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id,
                 meeting_record_id AS "meetingRecordId",
                 domain,
                 project_id AS "projectId",
                 title,
                 notes,
                 position,
                 created_at AS "createdAt"`,
      [
        acc,
        meetingRecordId,
        domain,
        projectId,
        title.slice(0, MAX_MEETING_TITLE_LEN),
        (input.notes ?? '').trim().slice(0, MAX_MEETING_NOTES_LEN),
        position,
      ],
    );
    return (await enrichAgendaRows(viewer, rows))[0]!;
  });
}

/** Обновить пункт повестки совещания. */
export async function updateMeetingAgendaItem(
  itemId: number,
  input: UpdateAgendaItemInput,
  viewer: Viewer,
): Promise<MeetingAgendaItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const existing = (await pool.query<RawAgendaRow>(
      `${SELECT_AGENDA_SQL} WHERE a.account_id = $1 AND a.id = $2`,
      [acc, itemId],
    )).rows[0];
    if (!existing) throw httpError(404, 'Пункт повестки не найден');

    const meetingRecordId = Number(existing.meetingRecordId);
    await assertMeetingVisible(acc, meetingRecordId, viewer);
    await assertCanManageMeeting(meetingRecordId, viewer);

    const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
    if (!nextTitle) throw httpError(400, 'Тема пункта повестки не может быть пустой');
    const nextDomain = input.domain ?? existing.domain;
    const nextProjectId = input.projectId !== undefined
      ? input.projectId
      : (existing.projectId != null ? Number(existing.projectId) : null);
    if (nextProjectId != null) await assertProjectAccess(nextProjectId, viewer);

    const nextNotes = input.notes !== undefined
      ? input.notes.trim().slice(0, MAX_MEETING_NOTES_LEN)
      : existing.notes;
    const nextPosition = input.position ?? Number(existing.position ?? 0);

    const { rows } = await pool.query<RawAgendaRow>(
      `UPDATE meeting_agenda_items
          SET domain = $3,
              project_id = $4,
              title = $5,
              notes = $6,
              position = $7
        WHERE account_id = $1 AND id = $2
        RETURNING id,
                  meeting_record_id AS "meetingRecordId",
                  domain,
                  project_id AS "projectId",
                  title,
                  notes,
                  position,
                  created_at AS "createdAt"`,
      [acc, itemId, nextDomain, nextProjectId, nextTitle.slice(0, MAX_MEETING_TITLE_LEN), nextNotes, nextPosition],
    );
    return (await enrichAgendaRows(viewer, rows))[0]!;
  });
}

/** Удалить пункт повестки совещания. */
export async function deleteMeetingAgendaItem(itemId: number, viewer: Viewer): Promise<{ ok: true }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const existing = (await pool.query<{ meetingRecordId: string }>(
      `SELECT meeting_record_id AS "meetingRecordId"
         FROM meeting_agenda_items
        WHERE account_id = $1 AND id = $2`,
      [acc, itemId],
    )).rows[0];
    if (!existing) throw httpError(404, 'Пункт повестки не найден');

    const meetingRecordId = Number(existing.meetingRecordId);
    await assertMeetingVisible(acc, meetingRecordId, viewer);
    await assertCanManageMeeting(meetingRecordId, viewer);

    await pool.query(`DELETE FROM meeting_agenda_items WHERE account_id = $1 AND id = $2`, [acc, itemId]);
    return { ok: true };
  });
}

/** Добавить поручение или решение в итоги совещания. */
export async function createMeetingOutcome(
  meetingRecordId: number,
  input: CreateOutcomeInput,
  viewer: Viewer,
): Promise<MeetingOutcomeItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const meeting = await assertMeetingVisible(acc, meetingRecordId, viewer);
    await assertCanManageMeeting(meetingRecordId, viewer);

    const title = input.title.trim();
    if (!title) throw httpError(400, 'Укажите формулировку поручения или решения');

    const agenda = await assertAgendaBelongsToMeeting(acc, meetingRecordId, input.agendaItemId);
    const projectId = input.projectId !== undefined
      ? input.projectId
      : (agenda?.projectId ?? meeting.projectId ?? null);
    if (projectId != null) await assertProjectAccess(projectId, viewer);
    await assertUserInAccountIfSet(acc, input.assigneeId);
    const dueAt = toNullableIso(input.dueAt);

    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO meeting_outcomes (
         account_id, meeting_record_id, agenda_item_id, kind, project_id,
         title, assignee_id, due_at, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        acc,
        meetingRecordId,
        input.agendaItemId ?? null,
        input.kind,
        projectId,
        title.slice(0, MAX_MEETING_TITLE_LEN),
        input.assigneeId ?? null,
        dueAt,
        viewer.userId,
      ],
    );
    const created = await readRawOutcome(acc, Number(rows[0]!.id));
    if (!created) throw httpError(500, 'Итог совещания не найден после сохранения');
    return (await enrichOutcomeRows(acc, viewer, [created]))[0]!;
  });
}

/** Обновить поручение или решение совещания. */
export async function updateMeetingOutcome(
  outcomeId: number,
  input: UpdateOutcomeInput,
  viewer: Viewer,
): Promise<MeetingOutcomeItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const existing = await readRawOutcome(acc, outcomeId);
    if (!existing) throw httpError(404, 'Итог совещания не найден');

    const meetingRecordId = Number(existing.meetingRecordId);
    await assertMeetingVisible(acc, meetingRecordId, viewer);
    await assertCanManageMeeting(meetingRecordId, viewer);

    const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
    if (!nextTitle) throw httpError(400, 'Формулировка не может быть пустой');
    const nextAgendaId = input.agendaItemId !== undefined
      ? input.agendaItemId
      : (existing.agendaItemId != null ? Number(existing.agendaItemId) : null);
    if (input.agendaItemId !== undefined) {
      await assertAgendaBelongsToMeeting(acc, meetingRecordId, nextAgendaId);
    }

    const nextProjectId = input.projectId !== undefined
      ? input.projectId
      : (existing.projectId != null ? Number(existing.projectId) : null);
    if (nextProjectId != null) await assertProjectAccess(nextProjectId, viewer);

    const nextAssigneeId = input.assigneeId !== undefined
      ? input.assigneeId
      : (existing.assigneeId != null ? Number(existing.assigneeId) : null);
    if (input.assigneeId !== undefined) await assertUserInAccountIfSet(acc, nextAssigneeId);

    const nextDueAt = input.dueAt !== undefined
      ? toNullableIso(input.dueAt)
      : (existing.dueAt ? toIso(existing.dueAt) : null);

    await pool.query(
      `UPDATE meeting_outcomes
          SET agenda_item_id = $3,
              kind = $4,
              project_id = $5,
              title = $6,
              assignee_id = $7,
              due_at = $8
        WHERE account_id = $1 AND id = $2`,
      [
        acc,
        outcomeId,
        nextAgendaId,
        input.kind ?? existing.kind,
        nextProjectId,
        nextTitle.slice(0, MAX_MEETING_TITLE_LEN),
        nextAssigneeId,
        nextDueAt,
      ],
    );

    const updated = await readRawOutcome(acc, outcomeId);
    if (!updated) throw httpError(404, 'Итог совещания не найден');
    return (await enrichOutcomeRows(acc, viewer, [updated]))[0]!;
  });
}

/** Удалить поручение или решение совещания. */
export async function deleteMeetingOutcome(outcomeId: number, viewer: Viewer): Promise<{ ok: true }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const existing = await readRawOutcome(acc, outcomeId);
    if (!existing) throw httpError(404, 'Итог совещания не найден');

    const meetingRecordId = Number(existing.meetingRecordId);
    await assertMeetingVisible(acc, meetingRecordId, viewer);
    await assertCanManageMeeting(meetingRecordId, viewer);

    await pool.query(`DELETE FROM meeting_outcomes WHERE account_id = $1 AND id = $2`, [acc, outcomeId]);
    return { ok: true };
  });
}

/**
 * Превратить поручение/итог совещания в задачу.
 *
 * Идемпотентно: повторный вызов возвращает уже созданную задачу без дубликатов.
 * Если указан проект или направление 'project', задача создаётся с `_dev: true`
 * и попадает в «Разбор» проекта (`dev_intake_state.state = 'open'`).
 */
export async function promoteOutcomeToTask(
  outcomeId: number,
  viewer: Viewer,
): Promise<{ outcome: MeetingOutcomeItem; taskId: number; alreadyCreated: boolean }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'create'))) {
      throw httpError(403, 'Недостаточно прав для создания задачи');
    }
    const acc = await accountId();
    const existing = await readRawOutcome(acc, outcomeId);
    if (!existing) throw httpError(404, 'Итог совещания не найден');

    const meetingRecordId = Number(existing.meetingRecordId);
    const meeting = await assertMeetingVisible(acc, meetingRecordId, viewer);

    // Идемпотентная проверка: если связанная задача уже есть и не удалена — не создаём дубль.
    if (existing.createdRecordId != null) {
      const linkedId = Number(existing.createdRecordId);
      const live = (await pool.query<{ id: string }>(
        `SELECT id FROM records WHERE account_id = $1 AND id = $2 AND deleted_at IS NULL`,
        [acc, linkedId],
      )).rows[0];
      if (live) {
        const enriched = (await enrichOutcomeRows(acc, viewer, [existing]))[0]!;
        return { outcome: enriched, taskId: linkedId, alreadyCreated: true };
      }
    }

    const effectiveProjectId = existing.projectId != null
      ? Number(existing.projectId)
      : (existing.agendaProjectId != null
          ? Number(existing.agendaProjectId)
          : (existing.meetingProjectId != null ? Number(existing.meetingProjectId) : meeting.projectId));

    const effectiveDomain: MeetingAgendaDomain = existing.agendaDomain ?? 'project';
    const isDevDomain = effectiveProjectId != null || effectiveDomain === 'project';

    if (effectiveProjectId != null) {
      await assertProjectAccess(effectiveProjectId, viewer);
      await assertMayChangeTask(effectiveProjectId, viewer.userId);
    }

    const assigneeIds = existing.assigneeId != null ? [Number(existing.assigneeId)] : [];
    const dueAt = existing.dueAt ? toIso(existing.dueAt) : undefined;

    let hookRan = false;
    const recordInput: CreationRecord = {
      objectTypeKey: 'task',
      title: existing.title,
      ...(effectiveProjectId != null ? { projectId: effectiveProjectId } : {}),
      assigneeIds,
      ...(dueAt ? { dueAt } : {}),
      data: isDevDomain ? { _dev: true } : {},
    };

    recordInput[finishRecordCreation] = async (client, recId) => {
      hookRan = true;
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('meeting_outcome_task'), $1::int)`, [outcomeId % 2147483647]);
      const current = (await client.query<{ live_id: string | null }>(
        `SELECT r.id AS live_id
           FROM meeting_outcomes o
           LEFT JOIN records r ON r.id = o.created_record_id AND r.account_id = o.account_id AND r.deleted_at IS NULL
          WHERE o.account_id = $1 AND o.id = $2`,
        [acc, outcomeId],
      )).rows[0];
      if (current?.live_id) {
        throw new OutcomeTaskAlreadyLinkedError(Number(current.live_id));
      }
      if (isDevDomain) {
        await client.query(
          `INSERT INTO dev_intake_state (record_id, account_id, state)
           VALUES ($1, $2, 'open')
           ON CONFLICT (record_id) DO NOTHING`,
          [recId, acc],
        );
      }
      await client.query(
        `INSERT INTO record_actions (record_id, author_id, type, text, payload)
         VALUES ($1, $2, 'system', $3, $4::jsonb)`,
        [
          recId,
          viewer.userId,
          `Создано из итогов совещания «${meeting.title}»`,
          JSON.stringify({ kind: 'meeting_outcome', meetingRecordId, outcomeId }),
        ],
      );
      await client.query(
        `UPDATE meeting_outcomes
            SET created_record_id = $3
          WHERE account_id = $1 AND id = $2`,
        [acc, outcomeId, recId],
      );
    };

    let taskId: number;
    let alreadyCreated = false;
    try {
      const created = await createRecord(recordInput, viewer.userId);
      taskId = Number(created.id);
    } catch (err) {
      if (err instanceof OutcomeTaskAlreadyLinkedError) {
        taskId = err.existingRecordId;
        alreadyCreated = true;
      } else {
        throw err;
      }
    }

    // Резервный путь на случай, если createRecord замокан без вызова finishRecordCreation.
    if (!hookRan && !alreadyCreated) {
      if (isDevDomain) {
        await pool.query(
          `INSERT INTO dev_intake_state (record_id, account_id, state)
           VALUES ($1, $2, 'open')
           ON CONFLICT (record_id) DO NOTHING`,
          [taskId, acc],
        );
      }
      const linked = await pool.query<{ id: string }>(
        `UPDATE meeting_outcomes
            SET created_record_id = $3
          WHERE account_id = $1 AND id = $2 AND created_record_id IS NULL
          RETURNING id`,
        [acc, outcomeId, taskId],
      );
      if (!linked.rowCount) {
        const cur = await readRawOutcome(acc, outcomeId);
        if (cur?.createdRecordId) {
          taskId = Number(cur.createdRecordId);
          alreadyCreated = true;
        }
      }
    }

    const refreshed = await readRawOutcome(acc, outcomeId);
    if (!refreshed) throw httpError(404, 'Итог совещания не найден');
    return {
      outcome: (await enrichOutcomeRows(acc, viewer, [refreshed]))[0]!,
      taskId,
      alreadyCreated,
    };
  });
}

/**
 * Перенести решение совещания в журнал архитектурных/продуктовых решений (ADR, #433).
 * Идемпотентно: повторный вызов возвращает уже созданное решение без дубликатов.
 */
export async function promoteOutcomeToDecision(
  outcomeId: number,
  viewer: Viewer,
): Promise<{ outcome: MeetingOutcomeItem; decisionId: number; decision: DevDecisionItem | null; alreadyCreated: boolean }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'create'))) {
      throw httpError(403, 'Недостаточно прав для создания решения');
    }
    const acc = await accountId();
    const existing = await readRawOutcome(acc, outcomeId);
    if (!existing) throw httpError(404, 'Итог совещания не найден');

    const meetingRecordId = Number(existing.meetingRecordId);
    const meeting = await assertMeetingVisible(acc, meetingRecordId, viewer);

    if (existing.createdDecisionId != null) {
      const existingDecisionId = Number(existing.createdDecisionId);
      const live = (await pool.query<{ id: string }>(
        `SELECT id FROM dev_decisions WHERE account_id = $1 AND id = $2`,
        [acc, existingDecisionId],
      )).rows[0];
      if (live) {
        const enriched = (await enrichOutcomeRows(acc, viewer, [existing]))[0]!;
        return { outcome: enriched, decisionId: existingDecisionId, decision: null, alreadyCreated: true };
      }
    }

    const projectId = existing.projectId != null
      ? Number(existing.projectId)
      : (existing.agendaProjectId != null
          ? Number(existing.agendaProjectId)
          : (existing.meetingProjectId != null ? Number(existing.meetingProjectId) : meeting.projectId));

    if (projectId == null) {
      throw httpError(400, 'Укажите проект, чтобы перенести решение в журнал решений (ADR)');
    }

    const rationale = [
      `Принято на совещании «${meeting.title}» (#${meetingRecordId}).`,
      existing.agendaNotes?.trim() ? `Контекст повестки: ${existing.agendaNotes.trim()}` : '',
    ].filter(Boolean).join('\n');

    const createdDecision = await createDevDecision(
      {
        projectId,
        title: existing.title,
        decision: existing.title,
        rationale,
      },
      viewer,
    );

    const linked = await pool.query<{ id: string }>(
      `UPDATE meeting_outcomes
          SET created_decision_id = $3
        WHERE account_id = $1 AND id = $2 AND created_decision_id IS NULL
        RETURNING id`,
      [acc, outcomeId, createdDecision.id],
    );

    let decisionId = createdDecision.id;
    let alreadyCreated = false;
    let decisionObj: DevDecisionItem | null = createdDecision;

    if (!linked.rowCount) {
      // Параллельный запрос уже привязал решение: удаляем дубликат и возвращаем исходное.
      await pool.query(
        `DELETE FROM dev_decisions WHERE account_id = $1 AND id = $2`,
        [acc, createdDecision.id],
      );
      const cur = await readRawOutcome(acc, outcomeId);
      if (cur?.createdDecisionId) {
        decisionId = Number(cur.createdDecisionId);
        alreadyCreated = true;
        decisionObj = null;
      }
    }

    const refreshed = await readRawOutcome(acc, outcomeId);
    if (!refreshed) throw httpError(404, 'Итог совещания не найден');
    return {
      outcome: (await enrichOutcomeRows(acc, viewer, [refreshed]))[0]!,
      decisionId,
      decision: decisionObj,
      alreadyCreated,
    };
  });
}

/**
 * Материалы совещаний ТОЛЬКО для одного проекта (`GET /api/dev/projects/:projectId/meeting-items`):
 * пункты повестки, поручения и решения по этому проекту для `DevOverview.vue`.
 */
export async function listProjectMeetingItems(
  projectId: number,
  viewer: Viewer,
): Promise<ProjectMeetingItemsResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    await assertProjectAccess(projectId, viewer);

    const readScope = await readScopeOf(viewer);

    const agendaParams: unknown[] = [acc, projectId];
    const agendaScope = recordReadScopeSql(viewer, agendaParams, readScope);

    const outcomeParams: unknown[] = [acc, projectId];
    const outcomeScope = recordReadScopeSql(viewer, outcomeParams, readScope);

    const [agendaRes, outcomesRes, canCreateTask] = await Promise.all([
      pool.query<RawAgendaRow>(
        `SELECT a.id,
                a.meeting_record_id AS "meetingRecordId",
                r.title AS "meetingTitle",
                r.start_at AS "meetingStartAt",
                a.domain,
                a.project_id AS "projectId",
                a.title,
                a.notes,
                a.position,
                a.created_at AS "createdAt"
           FROM meeting_agenda_items a
           JOIN records r ON r.id = a.meeting_record_id AND r.account_id = a.account_id AND r.deleted_at IS NULL
          WHERE a.account_id = $1
            AND a.project_id = $2
            ${agendaScope}
          ORDER BY COALESCE(r.start_at, a.created_at) DESC, a.position ASC, a.id DESC
          LIMIT 100`,
        agendaParams,
      ),
      pool.query<RawOutcomeRow>(
        `SELECT o.id,
                o.meeting_record_id AS "meetingRecordId",
                o.agenda_item_id AS "agendaItemId",
                a.domain AS "agendaDomain",
                a.project_id AS "agendaProjectId",
                a.notes AS "agendaNotes",
                o.kind,
                o.project_id AS "projectId",
                r.project_id AS "meetingProjectId",
                r.title AS "meetingTitle",
                r.start_at AS "meetingStartAt",
                o.title,
                o.assignee_id AS "assigneeId",
                ${displayNameSql('au')} AS "assigneeName",
                o.due_at AS "dueAt",
                o.created_record_id AS "createdRecordId",
                o.created_decision_id AS "createdDecisionId",
                o.created_by AS "createdBy",
                ${displayNameSql('cu')} AS "createdByName",
                o.created_at AS "createdAt"
           FROM meeting_outcomes o
           JOIN records r ON r.id = o.meeting_record_id AND r.account_id = o.account_id AND r.deleted_at IS NULL
           LEFT JOIN meeting_agenda_items a ON a.id = o.agenda_item_id AND a.account_id = o.account_id
           LEFT JOIN users au ON au.id = o.assignee_id AND au.account_id = o.account_id
           LEFT JOIN users cu ON cu.id = o.created_by AND cu.account_id = o.account_id
          WHERE o.account_id = $1
            AND COALESCE(o.project_id, a.project_id) = $2
            ${outcomeScope}
          ORDER BY COALESCE(r.start_at, o.created_at) DESC, o.id DESC
          LIMIT 150`,
        outcomeParams,
      ),
      can('task', viewer.role, 'create'),
    ]);

    const [agendaItems, outcomes] = await Promise.all([
      enrichAgendaRows(viewer, agendaRes.rows),
      enrichOutcomeRows(acc, viewer, outcomesRes.rows),
    ]);

    return {
      projectId,
      agendaItems,
      actionItems: outcomes.filter((o) => o.kind === 'action_item'),
      decisions: outcomes.filter((o) => o.kind === 'decision'),
      canPromoteTask: canCreateTask,
      canPromoteDecision: canCreateTask,
    };
  });
}
