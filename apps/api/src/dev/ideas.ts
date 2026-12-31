// Сервис экрана «Замыслы» (GitLab #399, Figma 461:5596):
// список идей проекта, варианты решения с голосованием, обсуждение и
// принятие решения («Делаем → эпик» атомарно создаёт эпик-задачу в проекте/релизе,
// «Отложить» и «Не делаем» сохраняют причину).
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can } from '../permissions.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { assertMayChangeTask, isRecordAuditor, recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from './intake-common.js';
import { readScopeForRecords, readScopeOf } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { productsOfProjects } from './products.js';
import { visibleProjectsAmong, visibleProjectTitles } from './visible-projects.js';
import { runDecideDevIdea, type DecideIdeaInput, type IdeaTarget } from './ideas-decide.js';
import {
  epicProgressPercent,
  nextOptionLabel,
  optionVotePercent,
  summarizeIdeaCounts,
  type IdeaCounts,
  type IdeaStatus,
} from './ideas-rules.js';
import { t as tr } from '@avateam/shared';

export type { DecideIdeaInput } from './ideas-decide.js';

export const MAX_IDEA_TITLE_LEN = 240;
export const MAX_IDEA_COMMENT_LEN = 4000;
const MAX_IDEAS_PER_PROJECT = 300;
const MAX_OPTIONS_PER_IDEA = 12;
const MAX_COMMENTS_PER_IDEA = 200;

export interface IdeaOptionView {
  id: number;
  label: string;
  title: string;
  details: string;
  estimateHint: string;
  votes: number;
  percent: number;
  votedByMe: boolean;
}

export interface IdeaCommentView {
  id: number;
  authorId: number | null;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface IdeaEpicProgress {
  recordId: number;
  key: string;
  title: string;
  doneTasks: number;
  totalTasks: number;
  percent: number;
}

export interface IdeaReleaseRef {
  boardId: number;
  name: string;
  version: string | null;
  endsOn: string | null;
}

export interface DevIdeaItem {
  id: number;
  projectId: number;
  title: string;
  summary: string;
  problem: string;
  audience: string;
  audienceNote: string;
  successCriteria: string;
  sourceLabel: string;
  estimateHint: string;
  status: IdeaStatus;
  decisionReason: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  createdBy: number | null;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  votesTotal: number;
  myOptionId: number | null;
  options: IdeaOptionView[];
  commentsCount: number;
  comments: IdeaCommentView[];
  epic: IdeaEpicProgress | null;
  release: IdeaReleaseRef | null;
}

export interface DevIdeasListResult {
  projectId: number;
  projectName: string;
  counts: IdeaCounts;
  items: DevIdeaItem[];
  releases: IdeaReleaseRef[];
  canCreateEpic: boolean;
}

export interface CreateIdeaInput {
  projectId: number;
  title: string;
  summary?: string;
  problem?: string;
  audience?: string;
  audienceNote?: string;
  successCriteria?: string;
  sourceLabel?: string;
  estimateHint?: string;
  status?: 'draft' | 'discussing' | 'ready';
  options?: Array<{ title: string; details?: string; estimateHint?: string }>;
}

export interface UpdateIdeaInput {
  title?: string;
  summary?: string;
  problem?: string;
  audience?: string;
  audienceNote?: string;
  successCriteria?: string;
  sourceLabel?: string;
  estimateHint?: string;
  status?: 'draft' | 'discussing' | 'ready';
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Доступно сотрудникам');
}

async function assertProjectVisible(viewer: Viewer, projectId: number): Promise<string> {
  const titles = await visibleProjectTitles(viewer, [projectId]);
  const name = titles.get(projectId);
  if (!name) throw httpError(404, 'Проект не найден');
  return name;
}

interface IdeaRow {
  id: string;
  project_id: string;
  title: string;
  summary: string;
  problem: string;
  audience: string;
  audience_note: string;
  success_criteria: string;
  source_label: string;
  estimate_hint: string;
  status: IdeaStatus;
  decision_reason: string | null;
  release_board_id: string | null;
  epic_record_id: string | null;
  created_by: string | null;
  created_by_name: string | null;
  decided_by_name: string | null;
  decided_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

async function readVisibleOpenReleases(acc: number, viewer: Viewer, projectId: number): Promise<IdeaReleaseRef[]> {
  const prodMap = await productsOfProjects([projectId]);
  const productId = prodMap.get(projectId) ?? projectId;
  const candidateProjects = [...new Set([projectId, productId])];
  const visible = await visibleProjectsAmong(viewer, candidateProjects);
  const allowed = candidateProjects.filter((id) => visible.has(id));
  if (!allowed.length) return [];

  const { rows } = await pool.query<{
    board_id: string; name: string; version: string | null; ends_on: string | null;
  }>(
    `SELECT b.id AS board_id, b.name, dr.version, b.ends_on::text AS ends_on
       FROM boards b
       LEFT JOIN dev_releases dr ON dr.board_id = b.id AND dr.account_id = b.account_id
      WHERE b.account_id = $1
        AND b.project_id = ANY($2::bigint[])
        AND b.archived_at IS NULL
        AND b.closed_at IS NULL
        AND (dr.id IS NOT NULL OR b.kind = 'milestones')
      ORDER BY (dr.id IS NOT NULL) DESC, b.ends_on NULLS LAST, b.id DESC
      LIMIT 30`,
    [acc, allowed],
  );
  return rows.map((r) => ({
    boardId: Number(r.board_id),
    name: r.name,
    version: r.version,
    endsOn: r.ends_on,
  }));
}

async function readEpicProgressMap(
  acc: number,
  viewer: Viewer,
  epicIds: readonly number[],
): Promise<Map<number, IdeaEpicProgress>> {
  const out = new Map<number, IdeaEpicProgress>();
  const unique = [...new Set(epicIds)];
  if (!unique.length) return out;

  const params: unknown[] = [acc, unique];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, unique));
  const { rows: epics } = await pool.query<{ id: string; title: string }>(
    `SELECT r.id, r.title
       FROM records r
      WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
    params,
  );
  const visibleIds = epics.map((e) => Number(e.id));
  if (!visibleIds.length) return out;

  const childParams: unknown[] = [acc, visibleIds];
  const childScope = recordReadScopeSql(viewer, childParams, await readScopeOf(viewer));
  const [keys, childRes] = await Promise.all([
    projectKeysOfRecords(visibleIds, acc),
    pool.query<{ parent_id: string; total: number; done: number }>(
      `SELECT r.parent_id,
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE NOT ${RECORD_OPEN_SQL})::int AS done
         FROM records r
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1
          AND r.parent_id = ANY($2::bigint[])
          AND r.deleted_at IS NULL
          AND ${NOT_DUPLICATE_SQL}
          ${childScope}
        GROUP BY r.parent_id`,
      childParams,
    ),
  ]);
  const keyOf = taskKeyFormatter(keys);
  const countsByParent = new Map<number, { total: number; done: number }>();
  for (const row of childRes.rows) {
    countsByParent.set(Number(row.parent_id), { total: Number(row.total), done: Number(row.done) });
  }
  for (const e of epics) {
    const id = Number(e.id);
    const c = countsByParent.get(id) ?? { total: 0, done: 0 };
    out.set(id, {
      recordId: id,
      key: keyOf(id),
      title: e.title,
      doneTasks: c.done,
      totalTasks: c.total,
      percent: epicProgressPercent(c.done, c.total),
    });
  }
  return out;
}

async function readReleaseRefMap(
  acc: number,
  viewer: Viewer,
  boardIds: readonly number[],
): Promise<Map<number, IdeaReleaseRef>> {
  const out = new Map<number, IdeaReleaseRef>();
  const unique = [...new Set(boardIds)];
  if (!unique.length) return out;
  const { rows } = await pool.query<{
    board_id: string; project_id: string | null; name: string; version: string | null; ends_on: string | null;
  }>(
    `SELECT b.id AS board_id, b.project_id, b.name, dr.version, b.ends_on::text AS ends_on
       FROM boards b
       LEFT JOIN dev_releases dr ON dr.board_id = b.id AND dr.account_id = b.account_id
      WHERE b.account_id = $1 AND b.id = ANY($2::bigint[]) AND b.archived_at IS NULL`,
    [acc, unique],
  );
  const projIds = rows.flatMap((r) => (r.project_id ? [Number(r.project_id)] : []));
  const visible = projIds.length ? await visibleProjectsAmong(viewer, projIds) : new Set<number>();
  for (const r of rows) {
    const pid = r.project_id ? Number(r.project_id) : null;
    if (pid != null && !visible.has(pid)) continue;
    out.set(Number(r.board_id), {
      boardId: Number(r.board_id),
      name: r.name,
      version: r.version,
      endsOn: r.ends_on,
    });
  }
  return out;
}

/** Прочитать все замыслы проекта (с вариантами, голосами, комментариями и прогрессом эпиков). */
export async function listDevIdeas(projectId: number, viewer: Viewer): Promise<DevIdeasListResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const projectName = await assertProjectVisible(viewer, projectId);

    const [ideaRes, releases, canCreateEpic] = await Promise.all([
      pool.query<IdeaRow>(
        `SELECT i.id, i.project_id, i.title, i.summary, i.problem, i.audience, i.audience_note,
                i.success_criteria, i.source_label, i.estimate_hint, i.status, i.decision_reason,
                i.release_board_id, i.epic_record_id, i.created_by,
                ${displayNameSql('cu')} AS created_by_name,
                ${displayNameSql('du')} AS decided_by_name,
                i.decided_at, i.created_at, i.updated_at
           FROM dev_ideas i
           LEFT JOIN users cu ON cu.id = i.created_by AND cu.account_id = i.account_id
           LEFT JOIN users du ON du.id = i.decided_by AND du.account_id = i.account_id
          WHERE i.account_id = $1 AND i.project_id = $2
          ORDER BY i.updated_at DESC, i.id DESC
          LIMIT $3`,
        [acc, projectId, MAX_IDEAS_PER_PROJECT],
      ),
      readVisibleOpenReleases(acc, viewer, projectId),
      can('task', viewer.role, 'create'),
    ]);

    const ideaIds = ideaRes.rows.map((r) => Number(r.id));
    if (!ideaIds.length) {
      return {
        projectId,
        projectName,
        counts: summarizeIdeaCounts([]),
        items: [],
        releases,
        canCreateEpic,
      };
    }

    const epicIds = ideaRes.rows.flatMap((r) => (r.epic_record_id ? [Number(r.epic_record_id)] : []));
    const releaseBoardIds = ideaRes.rows.flatMap((r) => (r.release_board_id ? [Number(r.release_board_id)] : []));

    const [optRes, voteRes, commentRes, commentCountRes, epicMap, releaseMap] = await Promise.all([
      pool.query<{
        id: string; idea_id: string; label: string; title: string; details: string; estimate_hint: string; position: number;
      }>(
        `SELECT id, idea_id, label, title, details, estimate_hint, position
           FROM dev_idea_options
          WHERE account_id = $1 AND idea_id = ANY($2::bigint[])
          ORDER BY position ASC, id ASC`,
        [acc, ideaIds],
      ),
      pool.query<{ idea_id: string; option_id: string; user_id: string }>(
        `SELECT idea_id, option_id, user_id
           FROM dev_idea_votes
          WHERE account_id = $1 AND idea_id = ANY($2::bigint[])`,
        [acc, ideaIds],
      ),
      pool.query<{
        id: string; idea_id: string; author_id: string | null; author_name: string | null; body: string; created_at: Date;
      }>(
        `WITH ranked AS (
           SELECT c.id, c.idea_id, c.author_id, c.body, c.created_at,
                  row_number() OVER (PARTITION BY c.idea_id ORDER BY c.created_at DESC, c.id DESC) AS rn
             FROM dev_idea_comments c
            WHERE c.account_id = $1 AND c.idea_id = ANY($2::bigint[])
         )
         SELECT r.id, r.idea_id, r.author_id, ${displayNameSql('u')} AS author_name, r.body, r.created_at
           FROM ranked r
           LEFT JOIN users u ON u.id = r.author_id AND u.account_id = $1
          WHERE r.rn <= $3
          ORDER BY r.created_at ASC, r.id ASC`,
        [acc, ideaIds, MAX_COMMENTS_PER_IDEA],
      ),
      pool.query<{ idea_id: string; cnt: number }>(
        `SELECT idea_id, COUNT(*)::int AS cnt
           FROM dev_idea_comments
          WHERE account_id = $1 AND idea_id = ANY($2::bigint[])
          GROUP BY idea_id`,
        [acc, ideaIds],
      ),
      readEpicProgressMap(acc, viewer, epicIds),
      readReleaseRefMap(acc, viewer, releaseBoardIds),
    ]);

    const votesByOption = new Map<number, number>();
    const votesTotalByIdea = new Map<number, number>();
    const myVoteByIdea = new Map<number, number>();
    for (const v of voteRes.rows) {
      const iid = Number(v.idea_id);
      const oid = Number(v.option_id);
      votesByOption.set(oid, (votesByOption.get(oid) ?? 0) + 1);
      votesTotalByIdea.set(iid, (votesTotalByIdea.get(iid) ?? 0) + 1);
      if (Number(v.user_id) === viewer.userId) myVoteByIdea.set(iid, oid);
    }

    const optionsByIdea = new Map<number, IdeaOptionView[]>();
    for (const o of optRes.rows) {
      const iid = Number(o.idea_id);
      const oid = Number(o.id);
      const votes = votesByOption.get(oid) ?? 0;
      const total = votesTotalByIdea.get(iid) ?? 0;
      const list = optionsByIdea.get(iid) ?? [];
      list.push({
        id: oid,
        label: o.label,
        title: o.title,
        details: o.details,
        estimateHint: o.estimate_hint,
        votes,
        percent: optionVotePercent(votes, total),
        votedByMe: myVoteByIdea.get(iid) === oid,
      });
      optionsByIdea.set(iid, list);
    }

    const commentsByIdea = new Map<number, IdeaCommentView[]>();
    for (const c of commentRes.rows) {
      const iid = Number(c.idea_id);
      const list = commentsByIdea.get(iid) ?? [];
      list.push({
        id: Number(c.id),
        authorId: c.author_id == null ? null : Number(c.author_id),
        authorName: c.author_name || 'Сотрудник',
        body: c.body,
        createdAt: new Date(c.created_at).toISOString(),
      });
      commentsByIdea.set(iid, list);
    }
    const commentsCountMap = new Map<number, number>(commentCountRes.rows.map((r) => [Number(r.idea_id), Number(r.cnt)]));

    const items: DevIdeaItem[] = ideaRes.rows.map((r) => {
      const id = Number(r.id);
      const epicId = r.epic_record_id ? Number(r.epic_record_id) : null;
      const relBoardId = r.release_board_id ? Number(r.release_board_id) : null;
      return {
        id,
        projectId: Number(r.project_id),
        title: r.title,
        summary: r.summary,
        problem: r.problem,
        audience: r.audience,
        audienceNote: r.audience_note,
        successCriteria: r.success_criteria,
        sourceLabel: r.source_label,
        estimateHint: r.estimate_hint,
        status: r.status,
        decisionReason: r.decision_reason,
        decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
        decidedByName: r.decided_by_name || null,
        createdBy: r.created_by == null ? null : Number(r.created_by),
        createdByName: r.created_by_name || 'Сотрудник',
        createdAt: new Date(r.created_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
        votesTotal: votesTotalByIdea.get(id) ?? 0,
        myOptionId: myVoteByIdea.get(id) ?? null,
        options: optionsByIdea.get(id) ?? [],
        commentsCount: commentsCountMap.get(id) ?? (commentsByIdea.get(id)?.length ?? 0),
        comments: commentsByIdea.get(id) ?? [],
        epic: epicId != null ? (epicMap.get(epicId) ?? null) : null,
        release: relBoardId != null ? (releaseMap.get(relBoardId) ?? null) : null,
      };
    });

    return {
      projectId,
      projectName,
      counts: summarizeIdeaCounts(items.map((i) => i.status)),
      items,
      releases,
      canCreateEpic,
    };
  });
}

async function readIdeaTarget(acc: number, viewer: Viewer, ideaId: number): Promise<IdeaTarget> {
  const row = (await pool.query<{
    id: string; project_id: string; title: string; problem: string; status: IdeaStatus; epic_record_id: string | null;
  }>(
    `SELECT id, project_id, title, problem, status, epic_record_id
       FROM dev_ideas
      WHERE account_id = $1 AND id = $2`,
    [acc, ideaId],
  )).rows[0];
  if (!row) throw httpError(404, 'Замысел не найден');
  const projectId = Number(row.project_id);
  const projectName = await assertProjectVisible(viewer, projectId);
  return {
    id: Number(row.id),
    projectId,
    projectName,
    title: row.title,
    problem: row.problem,
    status: row.status,
    epicRecordId: row.epic_record_id ? Number(row.epic_record_id) : null,
  };
}

/** Создать новый замысел (и при желании первые варианты А/Б) в одной транзакции. */
export async function createDevIdea(input: CreateIdeaInput, viewer: Viewer): Promise<{ id: number }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    await assertProjectVisible(viewer, input.projectId);
    await assertMayChangeTask(input.projectId, viewer.userId);
    const title = input.title.trim();
    if (!title) throw httpError(400, 'Укажите название замысла');

    const options = (input.options ?? []).filter((o) => o.title.trim().length > 0).slice(0, MAX_OPTIONS_PER_IDEA);
    return tx(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO dev_ideas (
           account_id, project_id, title, summary, problem, audience, audience_note,
           success_criteria, source_label, estimate_hint, status, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id`,
        [
          acc,
          input.projectId,
          title.slice(0, MAX_IDEA_TITLE_LEN),
          (input.summary ?? '').trim().slice(0, 600),
          (input.problem ?? '').trim().slice(0, 4000),
          (input.audience ?? '').trim().slice(0, 500),
          (input.audienceNote ?? '').trim().slice(0, 300),
          (input.successCriteria ?? '').trim().slice(0, 2000),
          (input.sourceLabel ?? '').trim().slice(0, 200),
          (input.estimateHint ?? '').trim().slice(0, 80),
          input.status ?? 'discussing',
          viewer.userId,
        ],
      );
      const id = Number(rows[0]!.id);
      const labels: string[] = [];
      for (let idx = 0; idx < options.length; idx += 1) {
        const opt = options[idx]!;
        const label = nextOptionLabel(labels);
        labels.push(label);
        await client.query(
          `INSERT INTO dev_idea_options (account_id, idea_id, label, title, details, estimate_hint, position)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [acc, id, label, opt.title.trim().slice(0, 240), (opt.details ?? '').trim().slice(0, 600), (opt.estimateHint ?? '').trim().slice(0, 80), idx],
        );
      }
      return { id };
    });
  });
}

function assertIdeaStatusMutable(status: IdeaStatus): void {
  if (status === 'accepted') {
    throw httpError(409, 'Статус замысла с созданным эпиком менять нельзя');
  }
  if (status === 'postponed' || status === 'rejected') {
    throw httpError(409, tr('Статус замысла с принятым решением менять нельзя'));
  }
}

/** Обновить описание, аудиторию, критерий успеха или рабочий статус замысла. */
export async function updateDevIdea(ideaId: number, input: UpdateIdeaInput, viewer: Viewer): Promise<{ ok: true }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const target = await readIdeaTarget(acc, viewer, ideaId);
    await assertMayChangeTask(target.projectId, viewer.userId);
    if (input.status !== undefined) {
      assertIdeaStatusMutable(target.status);
    }
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [acc, ideaId];
    const push = (col: string, val: string): void => {
      sets.push(`${col} = $${params.push(val)}`);
    };
    if (input.title !== undefined) {
      const t = input.title.trim();
      if (!t) throw httpError(400, 'Название замысла не может быть пустым');
      push('title', t.slice(0, MAX_IDEA_TITLE_LEN));
    }
    if (input.summary !== undefined) push('summary', input.summary.trim().slice(0, 600));
    if (input.problem !== undefined) push('problem', input.problem.trim().slice(0, 4000));
    if (input.audience !== undefined) push('audience', input.audience.trim().slice(0, 500));
    if (input.audienceNote !== undefined) push('audience_note', input.audienceNote.trim().slice(0, 300));
    if (input.successCriteria !== undefined) push('success_criteria', input.successCriteria.trim().slice(0, 2000));
    if (input.sourceLabel !== undefined) push('source_label', input.sourceLabel.trim().slice(0, 200));
    if (input.estimateHint !== undefined) push('estimate_hint', input.estimateHint.trim().slice(0, 80));
    if (input.status !== undefined) {
      push('status', input.status);
      const lockKey = `${acc}:${ideaId}`;
      await tx(async (client) => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('dev_idea_decide'), hashtext($1))`, [lockKey]);
        const current = (await client.query<{ status: IdeaStatus }>(
          `SELECT status
             FROM dev_ideas
            WHERE account_id = $1 AND id = $2
            FOR UPDATE`,
          [acc, ideaId],
        )).rows[0];
        if (!current) throw httpError(404, 'Замысел не найден');
        assertIdeaStatusMutable(current.status);
        await client.query(
          `UPDATE dev_ideas SET ${sets.join(', ')} WHERE account_id = $1 AND id = $2`,
          params,
        );
      });
      return { ok: true };
    }

    await pool.query(
      `UPDATE dev_ideas SET ${sets.join(', ')} WHERE account_id = $1 AND id = $2`,
      params,
    );
    return { ok: true };
  });
}

/** Добавить вариант решения к замыслу (под блокировкой строки замысла). */
export async function addDevIdeaOption(
  ideaId: number,
  input: { title: string; details?: string; estimateHint?: string },
  viewer: Viewer,
): Promise<{ id: number; label: string }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const target = await readIdeaTarget(acc, viewer, ideaId);
    await assertMayChangeTask(target.projectId, viewer.userId);
    const title = input.title.trim();
    if (!title) throw httpError(400, 'Укажите название варианта');

    return tx(async (client) => {
      const locked = (await client.query<{ id: string }>(
        `SELECT id FROM dev_ideas WHERE account_id = $1 AND id = $2 FOR UPDATE`,
        [acc, ideaId],
      )).rows[0];
      if (!locked) throw httpError(404, 'Замысел не найден');

      const { rows: existing } = await client.query<{ label: string }>(
        `SELECT label FROM dev_idea_options WHERE account_id = $1 AND idea_id = $2 ORDER BY position ASC, id ASC`,
        [acc, ideaId],
      );
      if (existing.length >= MAX_OPTIONS_PER_IDEA) {
        throw httpError(400, tr('В замысле не больше {v0} вариантов', { v0: MAX_OPTIONS_PER_IDEA }));
      }
      const label = nextOptionLabel(existing.map((r) => r.label));
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO dev_idea_options (account_id, idea_id, label, title, details, estimate_hint, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [acc, ideaId, label, title.slice(0, 240), (input.details ?? '').trim().slice(0, 600), (input.estimateHint ?? '').trim().slice(0, 80), existing.length],
      );
      await client.query('UPDATE dev_ideas SET updated_at = now() WHERE account_id = $1 AND id = $2', [acc, ideaId]);
      return { id: Number(rows[0]!.id), label };
    });
  });
}

/** Проголосовать за вариант замысла (повторный клик снимает голос). */
export async function toggleDevIdeaVote(
  ideaId: number,
  optionId: number,
  viewer: Viewer,
): Promise<{ optionId: number | null }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const target = await readIdeaTarget(acc, viewer, ideaId);
    if (await isRecordAuditor(target.projectId, viewer.userId)) {
      throw httpError(403, 'Роль «наблюдатель» на проекте — доступно только чтение');
    }

    const opt = (await pool.query<{ id: string }>(
      `SELECT id FROM dev_idea_options WHERE account_id = $1 AND idea_id = $2 AND id = $3`,
      [acc, ideaId, optionId],
    )).rows[0];
    if (!opt) throw httpError(404, 'Вариант не найден');

    const cur = (await pool.query<{ option_id: string }>(
      `SELECT option_id FROM dev_idea_votes WHERE account_id = $1 AND idea_id = $2 AND user_id = $3`,
      [acc, ideaId, viewer.userId],
    )).rows[0];
    if (cur && Number(cur.option_id) === optionId) {
      await pool.query(
        `DELETE FROM dev_idea_votes WHERE account_id = $1 AND idea_id = $2 AND user_id = $3`,
        [acc, ideaId, viewer.userId],
      );
      return { optionId: null };
    }
    await pool.query(
      `INSERT INTO dev_idea_votes (account_id, idea_id, option_id, user_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, idea_id, user_id) DO UPDATE SET option_id = EXCLUDED.option_id, created_at = now()`,
      [acc, ideaId, optionId, viewer.userId],
    );
    return { optionId };
  });
}

/** Добавить комментарий в обсуждение замысла. */
export async function addDevIdeaComment(ideaId: number, rawBody: string, viewer: Viewer): Promise<IdeaCommentView> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const target = await readIdeaTarget(acc, viewer, ideaId);
    if (await isRecordAuditor(target.projectId, viewer.userId)) {
      throw httpError(403, 'Роль «наблюдатель» на проекте — доступно только чтение');
    }
    const body = rawBody.trim();
    if (!body) throw httpError(400, 'Напишите текст комментария');
    if (body.length > MAX_IDEA_COMMENT_LEN) {
      throw httpError(400, tr('Комментарий не должен превышать {v0} символов', { v0: MAX_IDEA_COMMENT_LEN }));
    }
    const { rows } = await pool.query<{ id: string; created_at: Date }>(
      `INSERT INTO dev_idea_comments (account_id, idea_id, author_id, body)
       VALUES ($1, $2, $3, $4)
       RETURNING id, created_at`,
      [acc, ideaId, viewer.userId, body],
    );
    await pool.query('UPDATE dev_ideas SET updated_at = now() WHERE account_id = $1 AND id = $2', [acc, ideaId]);
    const userRow = (await pool.query<{ name: string }>(
      `SELECT ${displayNameSql('u')} AS name FROM users u WHERE u.id = $1 AND u.account_id = $2`,
      [viewer.userId, acc],
    )).rows[0];
    return {
      id: Number(rows[0]!.id),
      authorId: viewer.userId,
      authorName: userRow?.name || 'Сотрудник',
      body,
      createdAt: new Date(rows[0]!.created_at).toISOString(),
    };
  });
}

/**
 * Принять решение по замыслу («Делаем → эпик», «Отложить», «Не делаем»).
 */
export async function decideDevIdea(
  ideaId: number,
  input: DecideIdeaInput,
  viewer: Viewer,
): Promise<{ status: IdeaStatus; epic: { id: number; key: string; title: string } | null }> {
  return runDecideDevIdea(ideaId, input, viewer, readIdeaTarget);
}
