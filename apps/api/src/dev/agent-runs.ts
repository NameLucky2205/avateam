// Сервис объекта и экрана «Прогон агента» (GitLab #382, Figma 422:1813):
// создание/обновление прогона, пакетная привязка находок (задач в «Разборе»),
// расчёт качества прогона и автоматических рекомендаций «Что поправить у агента».
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can, visibleDataSql } from '../permissions.js';
import { isManagerRole } from '../record-rights.js';
import { assertMayChangeTask, recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from './intake-common.js';
import { labelsOf } from './intake-authors.js';
import { hiddenProjectRecordIds, readScopeForRecords, readScopeOf } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { visibleProjectsAmong, visibleProjectTitles } from './visible-projects.js';
import {
  evaluateAgentRunQuality,
  rejectCodeLabel,
  sanitizeRecordingUrl,
  verdictOfIntakeState,
  type AgentRunItemVerdict,
  type AgentRunQuality,
  type AgentRunStatus,
} from './agent-runs-rules.js';

const MAX_RUNS_LIST = 60;
const MAX_ITEMS_PER_RUN = 300;

export interface AgentRunSummary {
  id: number;
  projectId: number | null;
  projectName: string | null;
  agentUserId: number | null;
  agentName: string;
  initiatorId: number | null;
  initiatorName: string | null;
  title: string;
  versionLabel: string;
  scopeSummary: string;
  status: AgentRunStatus;
  screensChecked: number;
  actionsCount: number;
  duplicatesSkipped: number;
  tokensUsed: number;
  durationSec: number | null;
  recordingUrl: string | null;
  startedAt: string;
  finishedAt: string | null;
  counts: {
    total: number;
    pending: number;
    accepted: number;
    rejected: number;
    merged: number;
  };
}

export interface AgentRunFinding {
  recordId: number;
  key: string;
  title: string;
  stepNumber: number | null;
  verdict: AgentRunItemVerdict;
  intakeState: string;
  severity: string | null;
  area: string | null;
  labels: string[];
  rejectCode: string | null;
  rejectLabel: string | null;
  rejectReason: string | null;
  duplicateOfId: number | null;
  duplicateOfKey: string | null;
  triagedByName: string | null;
  triagedAt: string | null;
  inBacklog: boolean;
}

export interface AgentRunDetail extends AgentRunSummary {
  findings: AgentRunFinding[];
  quality: AgentRunQuality;
}

export interface CreateAgentRunInput {
  projectId?: number | null;
  agentUserId?: number | null;
  title: string;
  versionLabel?: string;
  scopeSummary?: string;
  status?: AgentRunStatus;
  screensChecked?: number;
  actionsCount?: number;
  duplicatesSkipped?: number;
  tokensUsed?: number;
  durationSec?: number | null;
  recordingUrl?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  items?: Array<{ recordId: number; stepNumber?: number | null }>;
}

export interface UpdateAgentRunInput {
  title?: string;
  versionLabel?: string;
  scopeSummary?: string;
  status?: AgentRunStatus;
  screensChecked?: number;
  actionsCount?: number;
  duplicatesSkipped?: number;
  tokensUsed?: number;
  durationSec?: number | null;
  recordingUrl?: string | null;
  finishedAt?: string | null;
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Доступно сотрудникам');
}

async function assertCanMutateRun(
  viewer: Viewer,
  projectId: number | null,
  ownerCheck?: { initiatorId: number | null; agentUserId: number | null },
): Promise<void> {
  if (projectId != null) {
    await assertMayChangeTask(projectId, viewer.userId);
    return;
  }
  if (!(await can('task', viewer.role, 'edit'))) {
    throw httpError(403, 'Недостаточно прав для изменения прогона агента');
  }
  if (ownerCheck && !isManagerRole(viewer.role)) {
    const isMine = ownerCheck.initiatorId === viewer.userId || ownerCheck.agentUserId === viewer.userId;
    if (!isMine) {
      throw httpError(403, 'Менять общий прогон может его инициатор, агент или администратор');
    }
  }
}

interface RunRow {
  id: string;
  project_id: string | null;
  project_name: string | null;
  agent_user_id: string | null;
  agent_name: string | null;
  initiator_id: string | null;
  initiator_name: string | null;
  title: string;
  version_label: string;
  scope_summary: string;
  status: AgentRunStatus;
  screens_checked: number;
  actions_count: number;
  duplicates_skipped: number;
  tokens_used: number;
  duration_sec: number | null;
  recording_url: string | null;
  started_at: Date;
  finished_at: Date | null;
}

function mapRunBase(r: RunRow): Omit<AgentRunSummary, 'counts'> {
  return {
    id: Number(r.id),
    projectId: r.project_id ? Number(r.project_id) : null,
    projectName: r.project_name || null,
    agentUserId: r.agent_user_id ? Number(r.agent_user_id) : null,
    agentName: r.agent_name || 'QA-агент',
    initiatorId: r.initiator_id ? Number(r.initiator_id) : null,
    initiatorName: r.initiator_name || null,
    title: r.title,
    versionLabel: r.version_label,
    scopeSummary: r.scope_summary,
    status: r.status,
    screensChecked: Number(r.screens_checked ?? 0),
    actionsCount: Number(r.actions_count ?? 0),
    duplicatesSkipped: Number(r.duplicates_skipped ?? 0),
    tokensUsed: Number(r.tokens_used ?? 0),
    durationSec: r.duration_sec == null ? null : Number(r.duration_sec),
    recordingUrl: sanitizeRecordingUrl(r.recording_url),
    startedAt: new Date(r.started_at).toISOString(),
    finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
  };
}

/** Список прогонов агентов, видимых пользователю (с фильтрацией по проекту ДО LIMIT). */
export async function listAgentRuns(
  viewer: Viewer,
  opts: { projectId?: number | null; projectIds?: readonly number[] | null } = {},
): Promise<{ items: AgentRunSummary[] }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    if (opts.projectId != null) {
      const vis = await visibleProjectsAmong(viewer, [opts.projectId]);
      if (!vis.has(opts.projectId)) return { items: [] };
    } else if (opts.projectIds != null) {
      if (opts.projectIds.length === 0) return { items: [] };
    }

    const hiddenIds = await hiddenProjectRecordIds(viewer.userId);
    const params: unknown[] = [acc, MAX_RUNS_LIST];
    const filters: string[] = [];
    if (opts.projectId != null) {
      filters.push(`AND ar.project_id = $${params.push(opts.projectId)}`);
    } else if (opts.projectIds != null) {
      const vis = await visibleProjectsAmong(viewer, opts.projectIds);
      const allowedIds = opts.projectIds.filter((id) => vis.has(id));
      if (!allowedIds.length) return { items: [] };
      filters.push(`AND ar.project_id = ANY($${params.push(allowedIds)}::bigint[])`);
    }
    if (hiddenIds.length) {
      filters.push(`AND (ar.project_id IS NULL OR NOT (ar.project_id = ANY($${params.push(hiddenIds)}::bigint[])))`);
    }

    const { rows } = await pool.query<RunRow>(
      `SELECT ar.id, ar.project_id, p.title AS project_name,
              ar.agent_user_id, ${displayNameSql('au')} AS agent_name,
              ar.initiator_id, ${displayNameSql('iu')} AS initiator_name,
              ar.title, ar.version_label, ar.scope_summary, ar.status,
              ar.screens_checked, ar.actions_count, ar.duplicates_skipped,
              ar.tokens_used, ar.duration_sec, ar.recording_url,
              ar.started_at, ar.finished_at
         FROM dev_agent_runs ar
         LEFT JOIN records p ON p.id = ar.project_id AND p.account_id = ar.account_id AND p.deleted_at IS NULL
         LEFT JOIN users au ON au.id = ar.agent_user_id AND au.account_id = ar.account_id
         LEFT JOIN users iu ON iu.id = ar.initiator_id AND iu.account_id = ar.account_id
        WHERE ar.account_id = $1 ${filters.join(' ')}
        ORDER BY ar.started_at DESC, ar.id DESC
        LIMIT $2`,
      params,
    );

    const runProjectIds = rows.flatMap((r) => (r.project_id ? [Number(r.project_id)] : []));
    const visibleProj = runProjectIds.length ? await visibleProjectsAmong(viewer, runProjectIds) : new Set<number>();
    const visibleRuns = rows.filter((r) => !r.project_id || visibleProj.has(Number(r.project_id)));
    if (!visibleRuns.length) return { items: [] };

    const runIds = visibleRuns.map((r) => Number(r.id));
    const itemParams: unknown[] = [acc, runIds];
    const itemScope = recordReadScopeSql(viewer, itemParams, await readScopeOf(viewer));
    const { rows: itemRows } = await pool.query<{ run_id: string; intake_state: string | null }>(
      `SELECT ri.run_id, dis.state AS intake_state
         FROM dev_agent_run_items ri
         JOIN records r ON r.id = ri.record_id AND r.account_id = ri.account_id AND r.deleted_at IS NULL
         LEFT JOIN dev_intake_state dis ON dis.record_id = r.id AND dis.account_id = r.account_id
        WHERE ri.account_id = $1 AND ri.run_id = ANY($2::bigint[]) ${itemScope}`,
      itemParams,
    );

    const countsByRun = new Map<number, AgentRunSummary['counts']>();
    for (const row of itemRows) {
      const rid = Number(row.run_id);
      const c = countsByRun.get(rid) ?? { total: 0, pending: 0, accepted: 0, rejected: 0, merged: 0 };
      const v = verdictOfIntakeState(row.intake_state);
      c.total += 1;
      if (v === 'accepted') c.accepted += 1;
      else if (v === 'rejected') c.rejected += 1;
      else if (v === 'merged') c.merged += 1;
      else c.pending += 1;
      countsByRun.set(rid, c);
    }

    return {
      items: visibleRuns.map((r) => ({
        ...mapRunBase(r),
        counts: countsByRun.get(Number(r.id)) ?? { total: 0, pending: 0, accepted: 0, rejected: 0, merged: 0 },
      })),
    };
  });
}

/** Детальная карточка прогона агента (GitLab #382, Figma 422:1813). */
export async function getAgentRun(runId: number, viewer: Viewer): Promise<AgentRunDetail | null> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const row = (await pool.query<RunRow>(
      `SELECT ar.id, ar.project_id, p.title AS project_name,
              ar.agent_user_id, ${displayNameSql('au')} AS agent_name,
              ar.initiator_id, ${displayNameSql('iu')} AS initiator_name,
              ar.title, ar.version_label, ar.scope_summary, ar.status,
              ar.screens_checked, ar.actions_count, ar.duplicates_skipped,
              ar.tokens_used, ar.duration_sec, ar.recording_url,
              ar.started_at, ar.finished_at
         FROM dev_agent_runs ar
         LEFT JOIN records p ON p.id = ar.project_id AND p.account_id = ar.account_id AND p.deleted_at IS NULL
         LEFT JOIN users au ON au.id = ar.agent_user_id AND au.account_id = ar.account_id
         LEFT JOIN users iu ON iu.id = ar.initiator_id AND iu.account_id = ar.account_id
        WHERE ar.account_id = $1 AND ar.id = $2`,
      [acc, runId],
    )).rows[0];
    if (!row) return null;

    const projectId = row.project_id ? Number(row.project_id) : null;
    if (projectId != null) {
      const vis = await visibleProjectsAmong(viewer, [projectId]);
      if (!vis.has(projectId)) return null;
    }

    const params: unknown[] = [acc, runId, MAX_ITEMS_PER_RUN];
    const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
    const { rows: itemRows } = await pool.query<{
      record_id: string;
      title: string;
      step_number: number | null;
      intake_state: string | null;
      severity: string | null;
      area: string | null;
      labels: unknown;
      reject_code: string | null;
      reject_reason: string | null;
      duplicate_of_id: string | null;
      triaged_by_name: string | null;
      triaged_at: Date | null;
      in_backlog: boolean;
    }>(
      `SELECT ri.record_id, r.title, ri.step_number,
              COALESCE(dis.state, 'open') AS intake_state,
              ${visibleDataSql(viewer.role, 'r.object_type_id', 'severity', "NULLIF(btrim(COALESCE(r.data->>'severity', '')), '')")} AS severity,
              COALESCE(
                ${visibleDataSql(viewer.role, 'r.object_type_id', 'area', "NULLIF(btrim(COALESCE(r.data->>'area', '')), '')")},
                ${visibleDataSql(viewer.role, 'r.object_type_id', 'module', "NULLIF(btrim(COALESCE(r.data->>'module', '')), '')")}
              ) AS area,
              r.data->'_gitlabIssue'->'labels' AS labels,
              dis.reject_code, dis.reject_reason, dis.duplicate_of_id,
              ${displayNameSql('tu')} AS triaged_by_name,
              dis.triaged_at,
              EXISTS (SELECT 1 FROM record_locations rl WHERE rl.record_id = r.id AND rl.account_id = r.account_id) AS in_backlog
         FROM dev_agent_run_items ri
         JOIN records r ON r.id = ri.record_id AND r.account_id = ri.account_id AND r.deleted_at IS NULL
         LEFT JOIN dev_intake_state dis ON dis.record_id = r.id AND dis.account_id = r.account_id
         LEFT JOIN users tu ON tu.id = dis.triaged_by AND tu.account_id = dis.account_id
        WHERE ri.account_id = $1 AND ri.run_id = $2 ${scope}
        ORDER BY (COALESCE(dis.state, 'open') IN ('open', 'snoozed')) DESC, ri.step_number ASC NULLS LAST, ri.id ASC
        LIMIT $3`,
      params,
    );

    const recordIds = itemRows.map((r) => Number(r.record_id));
    const dupIds = [...new Set(itemRows.flatMap((r) => (r.duplicate_of_id ? [Number(r.duplicate_of_id)] : [])))];

    // Проверяем видимость оригиналов дублей, чтобы не раскрывать ключи скрытых задач.
    const visibleDups = new Set<number>();
    if (dupIds.length) {
      const dParams: unknown[] = [acc, dupIds];
      const dScope = recordReadScopeSql(viewer, dParams, await readScopeForRecords(viewer, dupIds));
      const { rows: allowed } = await pool.query<{ id: string }>(
        `SELECT r.id FROM records r WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${dScope}`,
        dParams,
      );
      for (const a of allowed) visibleDups.add(Number(a.id));
    }

    const keys = await projectKeysOfRecords([...recordIds, ...visibleDups], acc);
    const keyOf = taskKeyFormatter(keys);

    const findings: AgentRunFinding[] = itemRows.map((r) => {
      const recId = Number(r.record_id);
      const verdict = verdictOfIntakeState(r.intake_state);
      const rawDupId = r.duplicate_of_id ? Number(r.duplicate_of_id) : null;
      const safeDupId = rawDupId != null && visibleDups.has(rawDupId) ? rawDupId : null;
      return {
        recordId: recId,
        key: keyOf(recId),
        title: r.title,
        stepNumber: r.step_number == null ? null : Number(r.step_number),
        verdict,
        intakeState: r.intake_state ?? 'open',
        severity: r.severity,
        area: r.area,
        labels: labelsOf(r.labels),
        rejectCode: r.reject_code,
        rejectLabel: r.reject_code ? rejectCodeLabel(r.reject_code) : null,
        rejectReason: r.reject_reason,
        duplicateOfId: safeDupId,
        duplicateOfKey: safeDupId != null ? keyOf(safeDupId) : null,
        triagedByName: r.triaged_by_name || null,
        triagedAt: r.triaged_at ? new Date(r.triaged_at).toISOString() : null,
        inBacklog: Boolean(r.in_backlog),
      };
    });

    const quality = evaluateAgentRunQuality(findings);
    return {
      ...mapRunBase(row),
      counts: {
        total: quality.total,
        pending: quality.pending,
        accepted: quality.accepted,
        rejected: quality.rejected,
        merged: quality.merged,
      },
      findings,
      quality,
    };
  });
}

async function attachItemsInDb(
  db: Db,
  acc: number,
  runId: number,
  items: ReadonlyArray<{ recordId: number; stepNumber?: number | null }>,
  viewer: Viewer,
): Promise<number> {
  const dedup = new Map<number, number | null>();
  for (const item of items.slice(0, MAX_ITEMS_PER_RUN)) {
    const prev = dedup.get(item.recordId);
    dedup.set(item.recordId, item.stepNumber ?? prev ?? null);
  }
  const wantedIds = [...dedup.keys()];
  if (!wantedIds.length) return 0;

  const params: unknown[] = [acc, wantedIds];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, wantedIds));
  const { rows: allowed } = await db.query<{ id: string }>(
    `SELECT r.id FROM records r WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
    params,
  );
  const allowedIds = allowed.map((r) => Number(r.id));
  if (!allowedIds.length) return 0;
  const steps = allowedIds.map((id) => dedup.get(id) ?? null);

  const res = await db.query(
    `INSERT INTO dev_agent_run_items (account_id, run_id, record_id, step_number)
     SELECT $1, $2, u.rid, u.step
       FROM unnest($3::bigint[], $4::int[]) AS u(rid, step)
     ON CONFLICT (account_id, run_id, record_id)
       DO UPDATE SET step_number = COALESCE(EXCLUDED.step_number, dev_agent_run_items.step_number)`,
    [acc, runId, allowedIds, steps],
  );
  return res.rowCount ?? allowedIds.length;
}

/** Создать прогон агента (и при желании сразу привязать видимые задачи) в одной транзакции. */
export async function createAgentRun(input: CreateAgentRunInput, viewer: Viewer): Promise<{ id: number }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const title = input.title.trim();
    if (!title) throw httpError(400, 'Укажите название прогона');

    if (input.projectId != null) {
      const vis = await visibleProjectTitles(viewer, [input.projectId]);
      if (!vis.has(input.projectId)) throw httpError(404, 'Проект не найден');
    }
    await assertCanMutateRun(viewer, input.projectId ?? null);

    if (input.agentUserId != null) {
      const agent = (await pool.query<{ id: string }>(
        `SELECT id FROM users WHERE id = $1 AND account_id = $2`,
        [input.agentUserId, acc],
      )).rows[0];
      if (!agent) throw httpError(400, 'Указанный агент не найден');
    }

    const recordingUrl = input.recordingUrl ? sanitizeRecordingUrl(input.recordingUrl) : null;
    if (input.recordingUrl && !recordingUrl) {
      throw httpError(400, 'Ссылка на запись прогона должна начинаться с http:// или https://');
    }

    return tx(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO dev_agent_runs (
           account_id, project_id, agent_user_id, initiator_id, title, version_label,
           scope_summary, status, screens_checked, actions_count, duplicates_skipped,
           tokens_used, duration_sec, recording_url, started_at, finished_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, COALESCE($15::timestamptz, now()), $16::timestamptz)
         RETURNING id`,
        [
          acc,
          input.projectId ?? null,
          input.agentUserId ?? viewer.userId,
          viewer.userId,
          title.slice(0, 240),
          (input.versionLabel ?? '').trim().slice(0, 120),
          (input.scopeSummary ?? '').trim().slice(0, 2000),
          input.status ?? 'running',
          input.screensChecked ?? 0,
          input.actionsCount ?? 0,
          input.duplicatesSkipped ?? 0,
          input.tokensUsed ?? 0,
          input.durationSec ?? null,
          recordingUrl,
          input.startedAt ?? null,
          input.finishedAt ?? null,
        ],
      );
      const runId = Number(rows[0]!.id);
      if (input.items?.length) {
        await attachItemsInDb(client, acc, runId, input.items, viewer);
      }
      return { id: runId };
    });
  });
}

/** Обновить параметры или завершить прогон агента. */
export async function updateAgentRun(runId: number, input: UpdateAgentRunInput, viewer: Viewer): Promise<{ ok: true }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const existing = (await pool.query<{ project_id: string | null; initiator_id: string | null; agent_user_id: string | null }>(
      `SELECT project_id, initiator_id, agent_user_id FROM dev_agent_runs WHERE account_id = $1 AND id = $2`,
      [acc, runId],
    )).rows[0];
    if (!existing) throw httpError(404, 'Прогон не найден');
    const pid = existing.project_id ? Number(existing.project_id) : null;
    if (pid != null) {
      const vis = await visibleProjectsAmong(viewer, [pid]);
      if (!vis.has(pid)) throw httpError(404, 'Прогон не найден');
    }
    await assertCanMutateRun(viewer, pid, {
      initiatorId: existing.initiator_id ? Number(existing.initiator_id) : null,
      agentUserId: existing.agent_user_id ? Number(existing.agent_user_id) : null,
    });

    const sets: string[] = [];
    const params: unknown[] = [acc, runId];
    if (input.title !== undefined) {
      const trimmed = input.title.trim();
      if (!trimmed) throw httpError(400, 'Название прогона не может быть пустым');
      sets.push(`title = $${params.push(trimmed.slice(0, 240))}`);
    }
    if (input.versionLabel !== undefined) sets.push(`version_label = $${params.push(input.versionLabel.trim().slice(0, 120))}`);
    if (input.scopeSummary !== undefined) sets.push(`scope_summary = $${params.push(input.scopeSummary.trim().slice(0, 2000))}`);
    if (input.status !== undefined) sets.push(`status = $${params.push(input.status)}`);
    if (input.screensChecked !== undefined) sets.push(`screens_checked = $${params.push(input.screensChecked)}`);
    if (input.actionsCount !== undefined) sets.push(`actions_count = $${params.push(input.actionsCount)}`);
    if (input.duplicatesSkipped !== undefined) sets.push(`duplicates_skipped = $${params.push(input.duplicatesSkipped)}`);
    if (input.tokensUsed !== undefined) sets.push(`tokens_used = $${params.push(input.tokensUsed)}`);
    if (input.durationSec !== undefined) sets.push(`duration_sec = $${params.push(input.durationSec)}`);
    if (input.recordingUrl !== undefined) {
      const safe = input.recordingUrl ? sanitizeRecordingUrl(input.recordingUrl) : null;
      if (input.recordingUrl && !safe) throw httpError(400, 'Некорректная ссылка на запись прогона');
      sets.push(`recording_url = $${params.push(safe)}`);
    }
    if (input.finishedAt !== undefined) sets.push(`finished_at = $${params.push(input.finishedAt)}::timestamptz`);
    if (!sets.length) throw httpError(400, 'Нечего обновлять');

    await pool.query(`UPDATE dev_agent_runs SET ${sets.join(', ')} WHERE account_id = $1 AND id = $2`, params);
    return { ok: true };
  });
}

/** Привязать найденные видимые задачи к прогону агента пакетно. */
export async function attachAgentRunItems(
  runId: number,
  items: ReadonlyArray<{ recordId: number; stepNumber?: number | null }>,
  viewer: Viewer,
): Promise<{ attached: number }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const run = (await pool.query<{ project_id: string | null; initiator_id: string | null; agent_user_id: string | null }>(
      `SELECT project_id, initiator_id, agent_user_id FROM dev_agent_runs WHERE account_id = $1 AND id = $2`,
      [acc, runId],
    )).rows[0];
    if (!run) throw httpError(404, 'Прогон не найден');
    const pid = run.project_id ? Number(run.project_id) : null;
    if (pid != null) {
      const vis = await visibleProjectsAmong(viewer, [pid]);
      if (!vis.has(pid)) throw httpError(404, 'Прогон не найден');
    }
    await assertCanMutateRun(viewer, pid, {
      initiatorId: run.initiator_id ? Number(run.initiator_id) : null,
      agentUserId: run.agent_user_id ? Number(run.agent_user_id) : null,
    });

    const attached = await attachItemsInDb(pool, acc, runId, items, viewer);
    return { attached };
  });
}
