// Регистрация регрессии / поломки в релизе по закрытой задаче (GitLab #416).
//
// Позволяет переоткрыть закрытую задачу или завести новый баг в Разбор / Бэклог
// с автоматическим заполнением data.brokenInReleaseId из релиза исходной задачи
// и связью rel к ней.

import { normalizeTaskComponent, normalizeTaskSeverity } from '@avateam/shared';
import { pool, tx } from '../db.js';
import { emit } from '../events.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can } from '../permissions.js';
import { assertMayChangeTask, recordReadScopeSql, setStatusInTransaction, type Viewer } from '../records.js';
import { teamForNewRecord } from '../teams.js';
import { boardColumnsCte } from './backlog-sql.js';
import { httpError } from './intake-common.js';
import { releaseHeads, releasesOfTasks, type ReleaseHead } from './product-releases.js';
import { projectForRecordClone, readScopeForRecords } from './project-access.js';

export type RegressionMode = 'reopen' | 'create_bug';
export type RegressionDestination = 'intake' | 'backlog';

export interface ReportRegressionInput {
  mode?: RegressionMode;
  brokenInReleaseId?: number | null;
  title?: string;
  description?: string;
  severity?: string;
  destination?: RegressionDestination;
}

export interface ReportRegressionResult {
  mode: RegressionMode;
  recordId: number;
  originalTaskId: number;
  brokenInReleaseId: number | null;
  brokenInReleaseName: string | null;
  linkId: number | null;
}

interface OriginalTaskRow {
  id: string;
  title: string;
  objectTypeId: string;
  statusSetId: string | null;
  statusKey: string | null;
  statusActive: boolean | null;
  projectId: string | null;
  teamId: string | null;
  counterpartyId: string | null;
  contactId: string | null;
  data: Record<string, unknown> | null;
}

const escHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Доступно сотрудникам');
}

function isClosedTask(row: Pick<OriginalTaskRow, 'statusActive' | 'statusKey'>): boolean {
  return row.statusActive === false || row.statusKey === 'done' || row.statusKey === 'cancelled';
}

function formatReleaseLabel(rel: Pick<ReleaseHead, 'name' | 'version'> | null): string | null {
  if (!rel) return null;
  return rel.version?.trim() || rel.name.trim() || null;
}

/**
 * Зафиксировать регрессию по закрытой задаче разработки (#416):
 *  - `mode = 'reopen'` — переоткрывает саму задачу с причиной возврата и `data.brokenInReleaseId`;
 *  - `mode = 'create_bug'` — создаёт новый баг в Разборе или Бэклоге с `data.brokenInReleaseId`
 *    и связью `rel` на исходную задачу.
 */
export async function reportTaskRegression(
  taskId: number,
  input: ReportRegressionInput,
  viewer: Viewer,
): Promise<ReportRegressionResult> {
  assertStaff(viewer);
  const mode: RegressionMode = input.mode === 'reopen' ? 'reopen' : 'create_bug';
  const destination: RegressionDestination = input.destination === 'backlog' ? 'backlog' : 'intake';
  const description = input.description?.trim().slice(0, 4000) ?? '';

  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const readScope = await readScopeForRecords(viewer, [taskId]);
    const params: unknown[] = [acc, taskId];
    const scope = recordReadScopeSql(viewer, params, readScope);

    const orig = (await pool.query<OriginalTaskRow>(
      `SELECT r.id, r.title, r.object_type_id AS "objectTypeId",
              ot.status_set_id AS "statusSetId",
              s.key AS "statusKey", s.active AS "statusActive",
              r.project_id AS "projectId", r.team_id AS "teamId",
              r.counterparty_id AS "counterpartyId", r.contact_id AS "contactId",
              r.data
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1 AND r.id = $2 AND r.deleted_at IS NULL ${scope}`,
      params,
    )).rows[0];
    if (!orig) throw httpError(404, 'Задача не найдена');
    if (!isClosedTask(orig)) {
      throw httpError(400, 'Отметить «Сломалось в релизе» можно только у закрытой задачи');
    }

    let resolvedRelease: ReleaseHead | null = null;
    if (input.brokenInReleaseId !== undefined) {
      if (input.brokenInReleaseId !== null) {
        const found = (await releaseHeads(viewer, { releaseIds: [input.brokenInReleaseId] }))[0];
        if (!found) throw httpError(404, 'Релиз не найден');
        resolvedRelease = found;
      }
    } else {
      resolvedRelease = (await releasesOfTasks(viewer, [taskId])).get(taskId) ?? null;
    }

    const brokenInReleaseId = resolvedRelease?.id ?? null;
    const brokenInReleaseName = formatReleaseLabel(resolvedRelease);

    if (mode === 'reopen') {
      if (!(await can('task', viewer.role, 'edit'))) {
        throw httpError(403, 'Недостаточно прав для изменения задачи');
      }
      await assertMayChangeTask(taskId, viewer.userId);

      return tx(async (c) => {
        const statusRow = (await c.query<{ key: string }>(
          `SELECT key FROM statuses
            WHERE status_set_id = $1 AND active IS DISTINCT FROM false
            ORDER BY CASE WHEN key = 'in_progress' THEN 0 WHEN is_initial THEN 1 ELSE 2 END, position, id
            LIMIT 1`,
          [orig.statusSetId],
        )).rows[0];
        if (!statusRow) throw httpError(400, 'Не найден открытый статус для переоткрытия задачи');

        const patch: Record<string, unknown> = {
          reopenedByRegression: true,
          ...(brokenInReleaseId != null ? { brokenInReleaseId } : {}),
          ...(brokenInReleaseName ? { foundInRelease: brokenInReleaseName } : {}),
        };
        await c.query(
          `UPDATE records
              SET data = COALESCE(data, '{}'::jsonb) || $1::jsonb,
                  updated_at = now()
            WHERE id = $2 AND account_id = $3`,
          [JSON.stringify(patch), taskId, acc],
        );

        const releaseNote = brokenInReleaseName ? `Сломалось в релизе ${brokenInReleaseName}` : 'Регрессия после закрытия';
        const fullNote = description ? `${releaseNote}. ${description}` : releaseNote;

        await setStatusInTransaction(c, taskId, statusRow.key, viewer.userId, {
          role: viewer.role,
          returnReason: 'not_working',
          returnNote: fullNote.slice(0, 1000),
          comment: fullNote,
        });

        await c.query(
          `INSERT INTO record_actions (record_id, author_id, type, text, payload)
           VALUES ($1, $2, 'system', $3, $4::jsonb)`,
          [
            taskId,
            viewer.userId,
            fullNote,
            JSON.stringify({
              kind: 'regression_reopened',
              brokenInReleaseId,
              brokenInReleaseName,
            }),
          ],
        );

        return {
          mode: 'reopen',
          recordId: taskId,
          originalTaskId: taskId,
          brokenInReleaseId,
          brokenInReleaseName,
          linkId: null,
        };
      });
    }

    // mode === 'create_bug'
    if (!(await can('task', viewer.role, 'create'))) {
      throw httpError(403, 'Недостаточно прав для создания задачи');
    }

    const origData = (orig.data && typeof orig.data === 'object' ? orig.data : {}) as Record<string, unknown>;
    const normalizedSeverity = normalizeTaskSeverity(input.severity)
      ?? normalizeTaskSeverity(origData.severity)
      ?? 'P1';
    const origComponent = normalizeTaskComponent(origData.component ?? origData.area ?? origData.module);
    const bugTitle = input.title?.trim().slice(0, 500) || `Регрессия: ${orig.title}`.slice(0, 500);
    const directProjectId = orig.projectId == null ? null : Number(orig.projectId);
    // Переносим ограничения видимости от закрытых досок и цепочки parent_id (#764).
    const projectId = await projectForRecordClone(taskId, { projectId: directProjectId, parentId: null });
    const teamId = orig.teamId == null ? (await teamForNewRecord(viewer.userId)) : Number(orig.teamId);

    return tx(async (c) => {
      const initialStatus = (await c.query<{ id: string; timeLimit: number | null }>(
        `SELECT s.id, s.time_limit_minutes AS "timeLimit"
           FROM statuses s
          WHERE s.status_set_id = $1 AND s.active IS DISTINCT FROM false
          ORDER BY s.is_initial DESC, s.position, s.id
          LIMIT 1`,
        [orig.statusSetId],
      )).rows[0];

      const bugData: Record<string, unknown> = {
        _dev: true,
        severity: normalizedSeverity,
        regressionOfTaskId: taskId,
        ...(brokenInReleaseId != null ? { brokenInReleaseId } : {}),
        ...(brokenInReleaseName ? { foundInRelease: brokenInReleaseName } : {}),
        ...(origComponent ? { component: origComponent } : {}),
        _gitlabIssue: { labels: ['баг', 'регрессия'] },
      };

      const inserted = (await c.query<{ id: string }>(
        `INSERT INTO records
           (account_id, object_type_id, title, status_id, project_id, counterparty_id, contact_id,
            author_id, team_id, data, sla_deadline_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb,
                 CASE WHEN $11::int IS NULL THEN NULL ELSE now() + make_interval(mins => $11::int) END)
         RETURNING id`,
        [
          acc,
          Number(orig.objectTypeId),
          bugTitle,
          initialStatus ? Number(initialStatus.id) : null,
          projectId,
          orig.counterpartyId == null ? null : Number(orig.counterpartyId),
          orig.contactId == null ? null : Number(orig.contactId),
          viewer.userId,
          teamId,
          JSON.stringify(bugData),
          initialStatus?.timeLimit ?? null,
        ],
      )).rows[0]!;
      const newTaskId = Number(inserted.id);

      if (destination === 'backlog') {
        await c.query(
          `INSERT INTO dev_intake_state (account_id, record_id, state, triaged_by, triaged_at)
           VALUES ($1, $2, 'accepted', $3, now())`,
          [acc, newTaskId, viewer.userId],
        );
        if (projectId != null) {
          const backlogCol = (await c.query<{ boardId: string; columnId: string }>(
            `WITH wb AS (
               SELECT b.id FROM boards b
                WHERE b.account_id = $1 AND b.project_id = $2
                  AND b.archived_at IS NULL AND b.closed_at IS NULL
                  AND b.kind IN ('standard', 'backlog')
                ORDER BY (b.kind = 'backlog') DESC, b.position, b.id
                LIMIT 1
             ), col AS (${boardColumnsCte('SELECT id FROM wb')})
             SELECT bc.board_id AS "boardId", bc.id AS "columnId"
               FROM col JOIN board_columns bc ON bc.id = col.id
              WHERE col.is_backlog
              ORDER BY bc.position, bc.id
              LIMIT 1`,
            [acc, projectId],
          )).rows[0];
          if (backlogCol) {
            await c.query(
              `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
               VALUES ($1, $2, $3, $4, 0, true)
               ON CONFLICT (record_id, board_id) DO NOTHING`,
              [acc, newTaskId, Number(backlogCol.boardId), Number(backlogCol.columnId)],
            );
          }
        }
      } else {
        await c.query(
          `INSERT INTO dev_intake_state (account_id, record_id, state)
           VALUES ($1, $2, 'open')`,
          [acc, newTaskId],
        );
      }

      if (description) {
        const html = `<p>${escHtml(description).replace(/\n/g, '<br>')}</p>`;
        await c.query(
          `INSERT INTO record_pages (account_id, record_id, content, plain, updated_by, updated_at)
           VALUES ($1, $2, $3, $4, $5, now())
           ON CONFLICT (record_id) DO UPDATE
             SET content = EXCLUDED.content, plain = EXCLUDED.plain, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [acc, newTaskId, html, description, viewer.userId],
        );
      }

      const linkRow = (await c.query<{ id: string }>(
        `INSERT INTO record_links (from_id, to_id, kind)
         VALUES ($1, $2, 'rel')
         RETURNING id`,
        [newTaskId, taskId],
      )).rows[0]!;
      const linkId = Number(linkRow.id);

      const relSuffix = brokenInReleaseName ? ` (релиз ${brokenInReleaseName})` : '';
      await c.query(
        `INSERT INTO record_actions (record_id, author_id, type, text, payload)
         VALUES ($1, $2, 'system', $3, $4::jsonb)`,
        [
          newTaskId,
          viewer.userId,
          `Регрессия по задаче #${taskId}${relSuffix}`,
          JSON.stringify({ kind: 'regression_created', originalTaskId: taskId, brokenInReleaseId, brokenInReleaseName }),
        ],
      );
      await c.query(
        `INSERT INTO record_actions (record_id, author_id, type, text, payload)
         VALUES ($1, $2, 'system', $3, $4::jsonb)`,
        [
          taskId,
          viewer.userId,
          `Заведена регрессия #${newTaskId}${relSuffix}`,
          JSON.stringify({ kind: 'regression_linked', bugTaskId: newTaskId, brokenInReleaseId, brokenInReleaseName }),
        ],
      );

      await emit(c, {
        accountId: acc,
        aggregateType: 'record',
        aggregateId: newTaskId,
        type: 'record.created',
        payload: { objectTypeKey: 'task', regressionOfTaskId: taskId, brokenInReleaseId },
        actorId: viewer.userId,
      });

      return {
        mode: 'create_bug',
        recordId: newTaskId,
        originalTaskId: taskId,
        brokenInReleaseId,
        brokenInReleaseName,
        linkId,
      };
    });
  });
}
