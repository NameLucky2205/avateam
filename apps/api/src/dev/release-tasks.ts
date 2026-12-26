// Задачи релиза для его карточки: что было в плане, что перенесли и добавили, что ушло
// (GitLab #392). Состав берёт из product-releases.ts, пометки — из dev_release_scope.
//
// Всё посчитано правами смотрящего. Снимок на старте полный, поэтому задача, которой человек
// не видит, не выходит отсюда ни строкой, ни числом. Оценка — только тем, кому видно это поле.
import { normalizeTaskComponent, normalizeTaskSeverity } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { visibleDataSql } from '../permissions.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { labelsOf } from './intake-authors.js';
import {
  compositionOf,
  parseReleaseTransferCount,
  readFoundInReleaseBugs,
  releaseHeads,
  releasesOfTasks,
  type ReleaseFoundBug,
} from './product-releases.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { readScopeForRecords } from './project-access.js';
import { releaseStates } from './release-state.js';
import { visibleProjectTitles } from './visible-projects.js';
import { estimateSql } from './estimate-sql.js';

export interface ReleaseTask {
  id: number;
  key: string;
  title: string;
  /** null — проект человеку не виден или не указан. */
  projectName: string | null;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  /** Когда закрыли, по истории статусов; у открытой — null. */
  closedAt: string | null;
  assignee: { name: string; agent: boolean } | null;
  sprintName: string | null;
  labels: string[];
  severity: string | null;
  component: string | null;
  estimate: number | null;
  /** Оценка на старте релиза. */
  plannedEstimate: number | null;
  /** Сколько раз возвращали с проверки или из закрытых. */
  returns: number;
  /** Была в составе, когда релиз запустили. */
  planned: boolean;
  /** Перенесли из другого релиза при его закрытии; name null — того релиза человек не видит. */
  carriedFrom: { name: string | null } | null;
  /** Заполнено «Найдено в релизе». */
  foundIn: string | null;
  addedAt: string | null;
  addedBy: string | null;
  /** Причина добавления в идущий релиз; null — не указана. */
  reason: string | null;
  /** Сколько раз задачу переносили между релизами (#416). */
  releaseTransferCount: number;
  /** Докуда дошёл код; null — кода нет или у проекта нет схемы выкладки. */
  code: { stage: string; live: boolean; reached: string | null; since: string | null } | null;
}

/** Задача была в плане, а теперь её в релизе нет. */
export interface ReleaseGoneTask {
  id: number;
  key: string;
  title: string;
  plannedEstimate: number | null;
  goneAt: string | null;
  why: 'moved' | 'removed' | 'deleted' | 'duplicate';
  /** Релиз, где задача теперь, если человек его видит. */
  movedTo: string | null;
}

export interface ReleaseTasks { tasks: ReleaseTask[]; gone: ReleaseGoneTask[]; foundInRelease?: ReleaseFoundBug[] }

interface Row {
  id: string; title: string; projectId: string | null; deleted: boolean; duplicate: boolean; closed: boolean; closedAt: Date | null;
  statusKey: string | null; statusName: string | null; assigneeName: string | null; assigneeKind: string | null;
  sprintName: string | null; sprintProjectId: string | null; labels: unknown; severity: string | null; component: string | null;
  foundIn: string | null; releaseTransferCount: string | null; estimate: number | null; plannedEstimate: number | null; returns: number;
  planned: boolean | null; carriedFrom: string | null; reason: string | null;
  addedAt: Date | null; addedBy: string | null; removedAt: Date | null;
}

const iso = (at: Date | null): string | null => (at ? new Date(at).toISOString() : null);
const text = (key: string): string => `NULLIF(btrim(COALESCE(r.data->>'${key}', '')), '')`;

/** null — доска не релиз или человек его не видит. Число запросов от числа задач не зависит. */
export async function readReleaseTasks(viewer: Viewer, boardId: number): Promise<ReleaseTasks | null> {
  return runWithActorPermissions(viewer.userId, async () => {
    const head = (await releaseHeads(viewer, { boardIds: [boardId] }))[0];
    if (!head) return null;
    const acc = await accountId();
    const now = new Set((await compositionOf([head], acc)).map((p) => p.recordId));
    // У закрытого релиза незаконченное ушло в следующий: это не изменение плана, и ушедших не ищем.
    const planned = head.closedAt ? [] : (await pool.query<{ id: string }>(
      'SELECT record_id AS id FROM dev_release_scope WHERE account_id = $1 AND release_id = $2 AND planned', [acc, head.id],
    )).rows.map((r) => Number(r.id));
    const ids = [...new Set([...now, ...planned])];
    const foundInRelease = await readFoundInReleaseBugs(viewer, head.id);
    if (!ids.length) return { tasks: [], gone: [], foundInRelease };

    const params: unknown[] = [acc, ids, head.id, head.boardId];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, ids));
    const field = (key: string, expr = text(key)): string => visibleDataSql(viewer.role, 'r.object_type_id', key, expr);
    const { rows } = await pool.query<Row>(
      `SELECT r.id, r.title, ${TASK_PROJECT_SQL} AS "projectId",
              r.deleted_at IS NOT NULL AS deleted, NOT ${NOT_DUPLICATE_SQL} AS duplicate,
              NOT ${RECORD_OPEN_SQL} AS closed, moves.closed_at AS "closedAt", COALESCE(moves.returns, 0)::int AS returns,
              s.key AS "statusKey", s.name AS "statusName", who.name AS "assigneeName", who.kind AS "assigneeKind",
              sprint.name AS "sprintName", sprint.project_id AS "sprintProjectId",
              r.data->'_gitlabIssue'->'labels' AS labels, ${field('severity')} AS severity,
              COALESCE(${field('component')}, ${field('area')}, ${field('module')}) AS component,
              ${field('foundInRelease')} AS "foundIn",
              r.data->>'releaseTransferCount' AS "releaseTransferCount",
              ${field('estimate', estimateSql())} AS estimate,
              ${field('estimate', 'mark.estimate')} AS "plannedEstimate",
              mark.planned, mark.carried_from AS "carriedFrom", mark.reason,
              COALESCE(link.added_at, card.added_at) AS "addedAt", link.added_by AS "addedBy", link.removed_at AS "removedAt"
         FROM unnest($2::bigint[]) AS want(id)
        CROSS JOIN LATERAL (SELECT * FROM records WHERE id = want.id AND account_id = $1 OFFSET 0) r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
         LEFT JOIN dev_release_scope mark ON mark.release_id = $3 AND mark.record_id = r.id
         LEFT JOIN LATERAL (
           SELECT ${displayNameSql('u')} AS name, u.kind FROM record_assignees a JOIN users u ON u.id = a.user_id
            WHERE a.record_id = r.id AND a.role = 'assignee' ORDER BY a.user_id LIMIT 1) who ON TRUE
         LEFT JOIN LATERAL (
           SELECT sp.name, b.project_id FROM dev_sprint_records sr
             JOIN dev_board_sprints sp ON sp.id = sr.sprint_id JOIN boards b ON b.id = sp.board_id AND b.archived_at IS NULL
            WHERE sr.record_id = r.id ORDER BY (sp.state = 'active') DESC, sp.id DESC LIMIT 1) sprint ON TRUE
         LEFT JOIN LATERAL (
           SELECT max(a.created_at) FILTER (WHERE t.active IS FALSE) AS closed_at,
                  count(*) FILTER (WHERE t.active IS NOT FALSE AND (f.active IS FALSE OR (f.key = 'review' AND t.position < f.position))) AS returns
             FROM record_actions a
             JOIN statuses f ON f.status_set_id = ot.status_set_id AND f.key = a.payload->>'fromKey'
             JOIN statuses t ON t.status_set_id = ot.status_set_id AND t.key = a.payload->>'toKey'
            WHERE a.record_id = r.id AND a.type = 'status_change') moves ON TRUE
         LEFT JOIN LATERAL (
           SELECT l.added_at, l.removed_at, ${displayNameSql('u')} AS added_by
             FROM dev_release_tasks l LEFT JOIN users u ON u.id = l.added_by
            WHERE l.release_id = $3 AND l.record_id = r.id ORDER BY l.id DESC LIMIT 1) link ON TRUE
         LEFT JOIN record_locations card ON card.record_id = r.id AND card.board_id = $4
        WHERE TRUE ${scope}
        ORDER BY r.id`, params);

    const inside = rows.filter((r) => now.has(Number(r.id)) && !r.deleted && !r.duplicate);
    const left = rows.filter((r) => !inside.includes(r) && r.planned === true && !head.closedAt);
    const shown = [...inside, ...left].map((r) => Number(r.id));
    const [keys, titles, code, from, elsewhere] = await Promise.all([
      projectKeysOfRecords(shown, acc),
      visibleProjectTitles(viewer, inside.flatMap((r) => [r.projectId, r.sprintProjectId]).map((id) => (id == null ? null : Number(id)))),
      releaseStates(inside.map((r) => Number(r.id))),
      releaseHeads(viewer, { releaseIds: [...new Set(inside.flatMap((r) => (r.carriedFrom ? [Number(r.carriedFrom)] : [])))] }),
      releasesOfTasks(viewer, left.map((r) => Number(r.id))),
    ]);
    const keyOf = taskKeyFormatter(keys);
    const names = new Map(from.map((h) => [h.id, h.version ?? h.name]));

    return {
      tasks: inside.map((r) => {
        const id = Number(r.id);
        const state = code.get(id);
        return {
          id, key: keyOf(id), title: r.title,
          projectName: r.projectId == null ? null : titles.get(Number(r.projectId)) ?? null,
          statusKey: r.statusKey, statusName: r.statusName, closed: r.closed, closedAt: r.closed ? iso(r.closedAt) : null,
          assignee: r.assigneeName ? { name: r.assigneeName, agent: r.assigneeKind === 'agent' } : null,
          // Спринт чужой закрытой доски не называем.
          sprintName: r.sprintProjectId == null || titles.has(Number(r.sprintProjectId)) ? r.sprintName : null,
          labels: labelsOf(r.labels), severity: normalizeTaskSeverity(r.severity), component: normalizeTaskComponent(r.component),
          estimate: r.estimate, plannedEstimate: r.plannedEstimate, returns: r.returns,
          planned: r.planned === true, carriedFrom: r.carriedFrom == null ? null : { name: names.get(Number(r.carriedFrom)) ?? null },
          foundIn: r.foundIn, addedAt: iso(r.addedAt), addedBy: r.addedBy, reason: r.reason,
          releaseTransferCount: parseReleaseTransferCount(r.releaseTransferCount),
          code: state ? { stage: state.stage, live: state.live, reached: state.reached, since: state.since } : null,
        };
      }),
      gone: left.map((r) => {
        const id = Number(r.id);
        const to = elsewhere.get(id);
        const movedTo = to && to.id !== head.id ? to.version ?? to.name : null;
        return {
          id, key: keyOf(id), title: r.title, plannedEstimate: r.plannedEstimate, goneAt: iso(r.removedAt), movedTo,
          why: r.deleted ? 'deleted' as const : r.duplicate ? 'duplicate' as const : movedTo ? 'moved' as const : 'removed' as const,
        };
      }),
      foundInRelease,
    };
  });
}
