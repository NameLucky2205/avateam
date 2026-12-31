// После релиза: черновик и публикация «Что нового» + задачи на обновление затронутых статей БЗ (GitLab #419).
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can } from '../permissions.js';
import { CHANGE_SECTIONS, type ChangeKind } from '../changelog/entries.js';
import { canReadHelpdeskKnowledge } from '../helpdesk/knowledge-access.js';
import { log } from '../logger.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { assertMayChangeTask, createRecord, getRecord, recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from './intake-common.js';
import { compositionOf, releaseHeads, type ReleaseHead } from './product-releases.js';
import { readScopeForRecords } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { assertMayRunRelease, boardManageRefusal, releaseRowOf } from './release-passport.js';
import { getPage } from './wiki.js';
import { wikiVisibleSql } from './wiki-access.js';
import type { WikiSpace } from './wiki-rights.js';

const pubLg = log('dev');

export const MAX_DRAFT_TITLE_LEN = 300;
export const MAX_DRAFT_BODY_LEN = 10000;

export interface TaskKbImpactItem {
  recordId: number;
  wikiPageId: number;
  title: string;
  space: WikiSpace;
  ownerId: number | null;
  ownerName: string | null;
  updateTaskId: number | null;
  updateTask: {
    id: number;
    key: string;
    title: string;
    statusName: string | null;
    closed: boolean;
  } | null;
  updatedAt: string;
}

export interface TaskKbImpactsResult {
  items: TaskKbImpactItem[];
  canManage: boolean;
}

export interface ReleaseKbImpactItem {
  wikiPageId: number;
  title: string;
  space: WikiSpace;
  ownerId: number | null;
  ownerName: string | null;
  tasks: Array<{ id: number; key: string; title: string }>;
  updateTask: {
    id: number;
    key: string;
    title: string;
    statusName: string | null;
    closed: boolean;
  } | null;
  status: 'done' | 'pending' | 'unscheduled';
}

export interface ReleasePublicationRecord {
  id: number;
  releaseId: number;
  draftTitle: string;
  draftBody: string;
  publishedAt: string | null;
  publishedBy: number | null;
  publishedByName: string | null;
  changelogEntryId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReleasePublicationView {
  releaseId: number;
  boardId: number;
  releaseName: string;
  version: string | null;
  status: 'none' | 'draft' | 'published';
  publication: ReleasePublicationRecord | null;
  kbImpacts: ReleaseKbImpactItem[];
  kbStats: {
    total: number;
    done: number;
    pending: number;
    unscheduled: number;
  };
  canManage: boolean;
}

export interface ClosedReleaseTaskSummary {
  id: number;
  key: string;
  title: string;
  resolution: string | null;
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Раздел публикаций релиза доступен только сотрудникам');
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function isFixTask(title: string, resolution: string | null): boolean {
  if (resolution === 'fixed') return true;
  return /^(fix|bug|hotfix|исправ|фикс|ошибк|баг)/i.test(title.trim());
}

/**
 * Чистая генерация черновика «Что нового» из закрытых задач релиза (#419).
 */
export function buildReleaseWhatsNewDraft(
  release: { productName: string; name: string; version: string | null; why?: string | null },
  closedTasks: readonly ClosedReleaseTaskSummary[],
): { draftTitle: string; draftBody: string } {
  const versionPart = release.version?.trim() ?? '';
  const namePart = release.name.trim();
  const baseLabel = versionPart && !namePart.toLowerCase().includes(versionPart.toLowerCase())
    ? `${namePart} (${versionPart})`
    : (namePart || versionPart || 'Релиз');
  const draftTitle = `${release.productName}: ${baseLabel}`.slice(0, MAX_DRAFT_TITLE_LEN);

  const features: ClosedReleaseTaskSummary[] = [];
  const fixes: ClosedReleaseTaskSummary[] = [];
  for (const t of closedTasks) {
    if (isFixTask(t.title, t.resolution)) fixes.push(t);
    else features.push(t);
  }

  const sections: string[] = [];
  const intro = release.why?.trim();
  if (intro) sections.push(intro);
  if (features.length) {
    sections.push(`Новое:\n${features.map((t) => `• ${t.key} ${t.title}`).join('\n')}`);
  }
  if (fixes.length) {
    sections.push(`Исправлено:\n${fixes.map((t) => `• ${t.key} ${t.title}`).join('\n')}`);
  }
  if (!sections.length) {
    sections.push(`Релиз «${baseLabel}» готов к публикации. Опишите ключевые изменения для пользователей.`);
  }

  return {
    draftTitle,
    draftBody: sections.join('\n\n').slice(0, MAX_DRAFT_BODY_LEN),
  };
}

async function canManageRelease(boardId: number, viewer: Viewer): Promise<boolean> {
  const refusal = await boardManageRefusal(boardId, viewer);
  if (!refusal) return true;
  const row = await releaseRowOf(pool, boardId);
  try {
    assertMayRunRelease(refusal, row, viewer);
    return true;
  } catch {
    return false;
  }
}

async function assertCanManageRelease(boardId: number, viewer: Viewer): Promise<ReleaseHead> {
  const head = (await releaseHeads(viewer, { boardIds: [boardId] }))[0];
  if (!head) throw httpError(404, 'Релиз не найден');
  const refusal = await boardManageRefusal(boardId, viewer);
  const row = await releaseRowOf(pool, boardId);
  assertMayRunRelease(refusal, row, viewer);
  return head;
}

/** Список статей вики/БЗ, отмеченных как затронутые задачей (#419). */
export async function listTaskKbImpacts(recordId: number, viewer: Viewer): Promise<TaskKbImpactsResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const rec = await getRecord(recordId, viewer);
    if (!rec) throw httpError(404, 'Задача не найдена');
    const acc = await accountId();
    const [canHelpdesk, canEditRole, canEditTask] = await Promise.all([
      canReadHelpdeskKnowledge(viewer, acc),
      can('task', viewer.role, 'edit'),
      assertMayChangeTask(recordId, viewer.userId).then(() => true, () => false),
    ]);

    const { rows } = await pool.query<{
      recordId: string;
      wikiPageId: string;
      title: string;
      space: WikiSpace;
      ownerId: string | null;
      ownerName: string | null;
      updateTaskId: string | null;
      updatedAt: Date | string;
    }>(
      `SELECT i.record_id AS "recordId",
              i.wiki_page_id AS "wikiPageId",
              p.title,
              p.space,
              COALESCE(p.updated_by, p.created_by) AS "ownerId",
              ${displayNameSql('u')} AS "ownerName",
              i.update_task_id AS "updateTaskId",
              i.updated_at AS "updatedAt"
         FROM dev_task_kb_impacts i
         JOIN dev_wiki_pages p ON p.id = i.wiki_page_id AND p.account_id = i.account_id
         LEFT JOIN users u ON u.id = COALESCE(p.updated_by, p.created_by) AND u.account_id = i.account_id
        WHERE i.account_id = $1
          AND i.record_id = $2
          AND p.archived_at IS NULL
          AND (
            (p.space = 'wiki' AND ${wikiVisibleSql('p.id', '$1', viewer)})
            OR (p.space = 'helpdesk' AND $3::boolean)
          )
        ORDER BY lower(p.title), p.id`,
      [acc, recordId, canHelpdesk],
    );

    const updateTaskIds = [...new Set(rows.flatMap((r) => (r.updateTaskId ? [Number(r.updateTaskId)] : [])))];
    const updateTaskMap = await loadTaskMetaMap(acc, viewer, updateTaskIds);

    return {
      items: rows.map((r) => {
        const utId = r.updateTaskId != null ? Number(r.updateTaskId) : null;
        const ut = utId != null ? updateTaskMap.get(utId) ?? null : null;
        return {
          recordId: Number(r.recordId),
          wikiPageId: Number(r.wikiPageId),
          title: r.title,
          space: r.space,
          ownerId: r.ownerId != null ? Number(r.ownerId) : null,
          ownerName: r.ownerName ?? null,
          updateTaskId: ut ? ut.id : null,
          updateTask: ut,
          updatedAt: toIso(r.updatedAt),
        };
      }),
      canManage: canEditRole && canEditTask,
    };
  });
}

/** Отметить статью вики/БЗ как затронутую задачей (#419). */
export async function addTaskKbImpact(
  recordId: number,
  wikiPageId: number,
  viewer: Viewer,
): Promise<TaskKbImpactsResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для редактирования задачи');
    }
    const rec = await getRecord(recordId, viewer);
    if (!rec) throw httpError(404, 'Задача не найдена');
    await assertMayChangeTask(recordId, viewer.userId);
    const acc = await accountId();

    const pageRow = (await pool.query<{ id: string; space: WikiSpace; kind: string; archivedAt: Date | null }>(
      `SELECT id, space, kind, archived_at AS "archivedAt"
         FROM dev_wiki_pages
        WHERE account_id = $1 AND id = $2`,
      [acc, wikiPageId],
    )).rows[0];
    if (!pageRow || pageRow.archivedAt != null || pageRow.kind !== 'page') {
      throw httpError(404, 'Статья базы знаний не найдена');
    }
    const readable = await getPage(wikiPageId, viewer, pageRow.space);
    if (!readable) throw httpError(404, 'Статья базы знаний не найдена или недоступна');

    await pool.query(
      `INSERT INTO dev_task_kb_impacts (account_id, record_id, wiki_page_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (record_id, wiki_page_id) DO NOTHING`,
      [acc, recordId, wikiPageId],
    );
    return listTaskKbImpacts(recordId, viewer);
  });
}

/** Снять отметку затронутой статьи БЗ с задачи (#419). */
export async function removeTaskKbImpact(
  recordId: number,
  wikiPageId: number,
  viewer: Viewer,
): Promise<TaskKbImpactsResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для редактирования задачи');
    }
    const rec = await getRecord(recordId, viewer);
    if (!rec) throw httpError(404, 'Задача не найдена');
    await assertMayChangeTask(recordId, viewer.userId);
    const acc = await accountId();

    await pool.query(
      `DELETE FROM dev_task_kb_impacts
        WHERE account_id = $1 AND record_id = $2 AND wiki_page_id = $3`,
      [acc, recordId, wikiPageId],
    );
    return listTaskKbImpacts(recordId, viewer);
  });
}

async function loadTaskMetaMap(
  acc: number,
  viewer: Viewer | null,
  recordIds: readonly number[],
): Promise<Map<number, { id: number; key: string; title: string; statusName: string | null; closed: boolean }>> {
  const unique = [...new Set(recordIds)];
  const out = new Map<number, { id: number; key: string; title: string; statusName: string | null; closed: boolean }>();
  if (!unique.length) return out;

  const params: unknown[] = [acc, unique];
  const scope = viewer ? recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, unique)) : '';
  const [res, keys] = await Promise.all([
    pool.query<{ id: string; title: string; statusName: string | null; closed: boolean }>(
      `SELECT r.id, r.title, s.name AS "statusName", NOT ${RECORD_OPEN_SQL} AS closed
         FROM records r
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
      params,
    ),
    projectKeysOfRecords(unique, acc),
  ]);
  const keyOf = taskKeyFormatter(keys);
  for (const r of res.rows) {
    const id = Number(r.id);
    out.set(id, {
      id,
      key: keyOf(id),
      title: r.title,
      statusName: r.statusName ?? null,
      closed: r.closed === true,
    });
  }
  return out;
}

/**
 * Автосоздание дедуплицированных задач на обновление затронутых статей БЗ для релиза (#419).
 * На одну статью в рамках релиза создаётся не более одной задачи обновления, назначенной на автора статьи.
 */
async function ensureKbUpdateTasksForRelease(
  acc: number,
  head: ReleaseHead,
  releaseRecordIds: readonly number[],
  actorId: number,
): Promise<number[]> {
  if (!releaseRecordIds.length) return [];
  const { rows } = await pool.query<{
    recordId: string;
    wikiPageId: string;
    title: string;
    ownerId: string | null;
    ownerActive: boolean;
    liveUpdateTaskId: string | null;
  }>(
    `SELECT i.record_id AS "recordId",
            i.wiki_page_id AS "wikiPageId",
            p.title,
            COALESCE(p.updated_by, p.created_by) AS "ownerId",
            COALESCE(u.status = 'active' AND u.is_staff, false) AS "ownerActive",
            ut.id AS "liveUpdateTaskId"
       FROM dev_task_kb_impacts i
       JOIN dev_wiki_pages p ON p.id = i.wiki_page_id AND p.account_id = i.account_id
       LEFT JOIN users u ON u.id = COALESCE(p.updated_by, p.created_by) AND u.account_id = i.account_id
       LEFT JOIN records ut ON ut.id = i.update_task_id AND ut.account_id = i.account_id AND ut.deleted_at IS NULL
      WHERE i.account_id = $1
        AND i.record_id = ANY($2::bigint[])
        AND p.archived_at IS NULL
        AND p.kind = 'page'
      ORDER BY i.wiki_page_id ASC, i.record_id ASC`,
    [acc, [...releaseRecordIds]],
  );
  if (!rows.length) return [];

  const groups = new Map<number, {
    wikiPageId: number;
    title: string;
    ownerId: number | null;
    ownerActive: boolean;
    recordIds: number[];
    existingTaskId: number | null;
  }>();

  for (const r of rows) {
    const pageId = Number(r.wikiPageId);
    const recId = Number(r.recordId);
    const existing = groups.get(pageId) ?? {
      wikiPageId: pageId,
      title: r.title,
      ownerId: r.ownerId != null ? Number(r.ownerId) : null,
      ownerActive: r.ownerActive === true,
      recordIds: [],
      existingTaskId: null,
    };
    existing.recordIds.push(recId);
    if (existing.existingTaskId == null && r.liveUpdateTaskId != null) {
      existing.existingTaskId = Number(r.liveUpdateTaskId);
    }
    groups.set(pageId, existing);
  }

  const label = head.version || head.name;
  const createdIds: number[] = [];

  for (const g of groups.values()) {
    let taskId = g.existingTaskId;
    if (taskId == null) {
      // Дополнительная проверка дедупликации по data-маркеру в БД (защита от параллельного вызова).
      const dupCheck = (await pool.query<{ id: string }>(
        `SELECT r.id
           FROM records r
           JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
          WHERE r.account_id = $1
            AND r.deleted_at IS NULL
            AND (r.data->>'kbUpdateForReleaseId')::text = $2
            AND (r.data->>'kbUpdateForPageId')::text = $3
          ORDER BY r.id ASC
          LIMIT 1`,
        [acc, String(head.id), String(g.wikiPageId)],
      )).rows[0];
      if (dupCheck) {
        taskId = Number(dupCheck.id);
      } else {
        try {
          const assigneeIds = g.ownerId != null && g.ownerActive ? [g.ownerId] : [];
          const created = await createRecord(
            {
              objectTypeKey: 'task',
              title: `Обновить статью БЗ «${g.title}» (${label})`.slice(0, 300),
              projectId: head.productId,
              assigneeIds,
              data: {
                _dev: true,
                kbUpdateForPageId: g.wikiPageId,
                kbUpdateForReleaseId: head.id,
              },
            },
            actorId,
          );
          taskId = Number(created.id);
          createdIds.push(taskId);
        } catch (err) {
          pubLg.warn({ err, releaseId: head.id, wikiPageId: g.wikiPageId }, 'не удалось создать задачу обновления статьи БЗ');
          continue;
        }
      }
    }

    if (taskId != null) {
      await pool.query(
        `UPDATE dev_task_kb_impacts
            SET update_task_id = $4, updated_at = now()
          WHERE account_id = $1 AND wiki_page_id = $2 AND record_id = ANY($3::bigint[])
            AND (update_task_id IS NULL OR update_task_id <> $4)`,
        [acc, g.wikiPageId, g.recordIds, taskId],
      );
    }
  }

  return createdIds;
}

async function loadClosedTasksForDraft(
  acc: number,
  recordIds: readonly number[],
  viewer?: Viewer,
): Promise<ClosedReleaseTaskSummary[]> {
  if (!recordIds.length) return [];
  const params: unknown[] = [acc, [...recordIds]];
  const scope = viewer ? recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, recordIds)) : '';
  const [res, keys] = await Promise.all([
    pool.query<{ id: string; title: string; resolution: string | null }>(
      `SELECT r.id, r.title, NULLIF(btrim(r.data->>'resolution'), '') AS resolution
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1
          AND r.id = ANY($2::bigint[])
          AND r.deleted_at IS NULL
          AND ${NOT_DUPLICATE_SQL}
          AND NOT ${RECORD_OPEN_SQL}
          AND COALESCE(s.key, '') <> 'cancelled'
          ${scope}
        ORDER BY r.id ASC
        LIMIT 200`,
      params,
    ),
    projectKeysOfRecords(recordIds, acc),
  ]);
  const keyOf = taskKeyFormatter(keys);
  return res.rows.map((r) => ({
    id: Number(r.id),
    key: keyOf(Number(r.id)),
    title: r.title,
    resolution: r.resolution,
  }));
}

/**
 * Автоматический хук при закрытии релиза (#419, #751): формирует черновик «Что нового»
 * и создаёт дедуплицированные задачи на обновление затронутых статей БЗ.
 * По умолчанию (`overwriteDraft: false`) существующий черновик не затирается, чтобы выпуск
 * релиза не уничтожал сохранённые вручную правки; явная пересборка передаёт `overwriteDraft: true`.
 */
export async function onReleaseClosedGeneratePublication(
  head: ReleaseHead,
  actorId: number,
  viewer?: Viewer,
  opts: { overwriteDraft?: boolean } = {},
): Promise<void> {
  const acc = await accountId();
  const pairs = await compositionOf([{ id: head.id, closedAt: head.closedAt }], acc);
  const recordIds = [...new Set(pairs.map((p) => p.recordId))];
  const [closedTasks, relRow] = await Promise.all([
    loadClosedTasksForDraft(acc, recordIds, viewer),
    releaseRowOf(pool, head.boardId),
  ]);
  const draft = buildReleaseWhatsNewDraft(
    { productName: head.productName, name: head.name, version: head.version, why: relRow?.why },
    closedTasks,
  );
  if (opts.overwriteDraft === true) {
    await pool.query(
      `INSERT INTO dev_release_publications (account_id, release_id, draft_title, draft_body)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, release_id) DO UPDATE
         SET draft_title = EXCLUDED.draft_title,
             draft_body = EXCLUDED.draft_body,
             updated_at = now()
        WHERE dev_release_publications.published_at IS NULL`,
      [acc, head.id, draft.draftTitle, draft.draftBody],
    );
  } else {
    await pool.query(
      `INSERT INTO dev_release_publications (account_id, release_id, draft_title, draft_body)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, release_id) DO NOTHING`,
      [acc, head.id, draft.draftTitle, draft.draftBody],
    );
  }
  await ensureKbUpdateTasksForRelease(acc, head, recordIds, actorId);
}

/** Прочитать статус публикации «Что нового» и список затронутых статей БЗ по релизу (#419). */
export async function getReleasePublication(
  boardId: number,
  viewer: Viewer,
): Promise<ReleasePublicationView> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const head = (await releaseHeads(viewer, { boardIds: [boardId] }))[0];
    if (!head) throw httpError(404, 'Релиз не найден');
    const acc = await accountId();

    const [pubRes, pairs, canManage, canHelpdesk] = await Promise.all([
      pool.query<{
        id: string;
        releaseId: string;
        draftTitle: string;
        draftBody: string;
        publishedAt: Date | string | null;
        publishedBy: string | null;
        publishedByName: string | null;
        changelogEntryId: string | null;
        createdAt: Date | string;
        updatedAt: Date | string;
      }>(
        `SELECT p.id, p.release_id AS "releaseId", p.draft_title AS "draftTitle", p.draft_body AS "draftBody",
                p.published_at AS "publishedAt", p.published_by AS "publishedBy",
                ${displayNameSql('u')} AS "publishedByName",
                p.changelog_entry_id AS "changelogEntryId",
                p.created_at AS "createdAt", p.updated_at AS "updatedAt"
           FROM dev_release_publications p
           LEFT JOIN users u ON u.id = p.published_by AND u.account_id = p.account_id
          WHERE p.account_id = $1 AND p.release_id = $2`,
        [acc, head.id],
      ),
      compositionOf([head], acc),
      canManageRelease(boardId, viewer),
      canReadHelpdeskKnowledge(viewer, acc),
    ]);

    const pubRow = pubRes.rows[0];
    const publication: ReleasePublicationRecord | null = pubRow
      ? {
          id: Number(pubRow.id),
          releaseId: Number(pubRow.releaseId),
          draftTitle: pubRow.draftTitle,
          draftBody: pubRow.draftBody,
          publishedAt: pubRow.publishedAt != null ? toIso(pubRow.publishedAt) : null,
          publishedBy: pubRow.publishedBy != null ? Number(pubRow.publishedBy) : null,
          publishedByName: pubRow.publishedByName ?? null,
          changelogEntryId: pubRow.changelogEntryId != null ? Number(pubRow.changelogEntryId) : null,
          createdAt: toIso(pubRow.createdAt),
          updatedAt: toIso(pubRow.updatedAt),
        }
      : null;

    const releaseRecordIds = [...new Set(pairs.map((p) => p.recordId))];
    const kbImpacts: ReleaseKbImpactItem[] = [];

    if (releaseRecordIds.length) {
      const { rows: impactRows } = await pool.query<{
        recordId: string;
        wikiPageId: string;
        title: string;
        space: WikiSpace;
        ownerId: string | null;
        ownerName: string | null;
        updateTaskId: string | null;
      }>(
        `SELECT i.record_id AS "recordId",
                i.wiki_page_id AS "wikiPageId",
                p.title,
                p.space,
                COALESCE(p.updated_by, p.created_by) AS "ownerId",
                ${displayNameSql('u')} AS "ownerName",
                i.update_task_id AS "updateTaskId"
           FROM dev_task_kb_impacts i
           JOIN dev_wiki_pages p ON p.id = i.wiki_page_id AND p.account_id = i.account_id
           LEFT JOIN users u ON u.id = COALESCE(p.updated_by, p.created_by) AND u.account_id = i.account_id
          WHERE i.account_id = $1
            AND i.record_id = ANY($2::bigint[])
            AND p.archived_at IS NULL
            AND (
              (p.space = 'wiki' AND ${wikiVisibleSql('p.id', '$1', viewer)})
              OR (p.space = 'helpdesk' AND $3::boolean)
            )
          ORDER BY lower(p.title), p.id`,
        [acc, releaseRecordIds, canHelpdesk],
      );

      const allTaskIds = [
        ...new Set([
          ...impactRows.map((r) => Number(r.recordId)),
          ...impactRows.flatMap((r) => (r.updateTaskId ? [Number(r.updateTaskId)] : [])),
        ]),
      ];
      const taskMap = await loadTaskMetaMap(acc, viewer, allTaskIds);

      const grouped = new Map<number, {
        wikiPageId: number;
        title: string;
        space: WikiSpace;
        ownerId: number | null;
        ownerName: string | null;
        tasks: Array<{ id: number; key: string; title: string }>;
        updateTaskId: number | null;
      }>();

      for (const r of impactRows) {
        const pageId = Number(r.wikiPageId);
        const recId = Number(r.recordId);
        const srcTask = taskMap.get(recId);
        if (!srcTask) continue;
        const g = grouped.get(pageId) ?? {
          wikiPageId: pageId,
          title: r.title,
          space: r.space,
          ownerId: r.ownerId != null ? Number(r.ownerId) : null,
          ownerName: r.ownerName ?? null,
          tasks: [],
          updateTaskId: null,
        };
        if (!g.tasks.some((t) => t.id === srcTask.id)) {
          g.tasks.push({ id: srcTask.id, key: srcTask.key, title: srcTask.title });
        }
        if (g.updateTaskId == null && r.updateTaskId != null) {
          g.updateTaskId = Number(r.updateTaskId);
        }
        grouped.set(pageId, g);
      }

      for (const g of grouped.values()) {
        const ut = g.updateTaskId != null ? taskMap.get(g.updateTaskId) ?? null : null;
        const status: ReleaseKbImpactItem['status'] = ut == null
          ? 'unscheduled'
          : (ut.closed ? 'done' : 'pending');
        kbImpacts.push({
          wikiPageId: g.wikiPageId,
          title: g.title,
          space: g.space,
          ownerId: g.ownerId,
          ownerName: g.ownerName,
          tasks: g.tasks,
          updateTask: ut,
          status,
        });
      }
    }

    const status: ReleasePublicationView['status'] = !publication
      ? 'none'
      : (publication.publishedAt ? 'published' : 'draft');

    return {
      releaseId: head.id,
      boardId: head.boardId,
      releaseName: head.name,
      version: head.version,
      status,
      publication,
      kbImpacts,
      kbStats: {
        total: kbImpacts.length,
        done: kbImpacts.filter((k) => k.status === 'done').length,
        pending: kbImpacts.filter((k) => k.status === 'pending').length,
        unscheduled: kbImpacts.filter((k) => k.status === 'unscheduled').length,
      },
      canManage,
    };
  });
}

/** Явно сгенерировать (или пересобрать) черновик «Что нового» и задачи обновления БЗ (#419). */
export async function generateReleasePublication(
  boardId: number,
  viewer: Viewer,
): Promise<ReleasePublicationView> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const head = await assertCanManageRelease(boardId, viewer);
    await onReleaseClosedGeneratePublication(head, viewer.userId, viewer, { overwriteDraft: true });
    return getReleasePublication(boardId, viewer);
  });
}

/** Сохранить правки человека в черновике «Что нового» до публикации (#419). */
export async function saveReleasePublicationDraft(
  boardId: number,
  input: { draftTitle?: string; draftBody?: string },
  viewer: Viewer,
): Promise<ReleasePublicationView> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const head = await assertCanManageRelease(boardId, viewer);
    const acc = await accountId();
    const existing = (await pool.query<{ draftTitle: string; draftBody: string; publishedAt: Date | null }>(
      `SELECT draft_title AS "draftTitle", draft_body AS "draftBody", published_at AS "publishedAt"
         FROM dev_release_publications
        WHERE account_id = $1 AND release_id = $2`,
      [acc, head.id],
    )).rows[0];
    if (existing?.publishedAt) {
      throw httpError(409, 'Релиз уже опубликован в «Что нового» и не может быть изменён как черновик');
    }

    const nextTitle = (input.draftTitle !== undefined ? input.draftTitle : (existing?.draftTitle ?? '')).trim().slice(0, MAX_DRAFT_TITLE_LEN);
    const nextBody = (input.draftBody !== undefined ? input.draftBody : (existing?.draftBody ?? '')).trim().slice(0, MAX_DRAFT_BODY_LEN);

    await pool.query(
      `INSERT INTO dev_release_publications (account_id, release_id, draft_title, draft_body)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, release_id) DO UPDATE
         SET draft_title = EXCLUDED.draft_title,
             draft_body = EXCLUDED.draft_body,
             updated_at = now()`,
      [acc, head.id, nextTitle, nextBody],
    );
    return getReleasePublication(boardId, viewer);
  });
}

/** Опубликовать проверенный черновик релиза в «Что нового» (`changelog_entries`) (#419). */
export async function publishReleasePublication(
  boardId: number,
  input: { draftTitle?: string; draftBody?: string; section?: string; kind?: ChangeKind },
  viewer: Viewer,
): Promise<ReleasePublicationView> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const head = await assertCanManageRelease(boardId, viewer);
    const acc = await accountId();
    const section = input.section && (CHANGE_SECTIONS as readonly string[]).includes(input.section)
      ? input.section
      : 'Разработка';
    const kind: ChangeKind = input.kind === 'fix' ? 'fix' : 'new';

    await tx(async (c: Db) => {
      const existing = (await c.query<{ id: string; draftTitle: string; draftBody: string; publishedAt: Date | null }>(
        `SELECT id, draft_title AS "draftTitle", draft_body AS "draftBody", published_at AS "publishedAt"
           FROM dev_release_publications
          WHERE account_id = $1 AND release_id = $2
          FOR UPDATE`,
        [acc, head.id],
      )).rows[0];
      if (existing?.publishedAt) {
        throw httpError(409, 'Релиз уже опубликован в «Что нового»');
      }

      const title = (input.draftTitle !== undefined ? input.draftTitle : (existing?.draftTitle ?? '')).trim().slice(0, MAX_DRAFT_TITLE_LEN);
      const body = (input.draftBody !== undefined ? input.draftBody : (existing?.draftBody ?? '')).trim().slice(0, MAX_DRAFT_BODY_LEN);
      if (!title) throw httpError(400, 'Укажите заголовок публикации «Что нового»');
      if (!body) throw httpError(400, 'Заполните текст публикации «Что нового»');

      const slug = `release-${head.id}`;
      const entryRes = await c.query<{ id: string }>(
        `INSERT INTO changelog_entries (account_id, release_id, slug, section, kind, title, body, version, published_by, published_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
         ON CONFLICT (account_id, slug) DO UPDATE
           SET section = EXCLUDED.section,
               kind = EXCLUDED.kind,
               title = EXCLUDED.title,
               body = EXCLUDED.body,
               version = EXCLUDED.version,
               published_by = EXCLUDED.published_by,
               published_at = now(),
               updated_at = now()
         RETURNING id`,
        [acc, head.id, slug, section, kind, title, body, head.version, viewer.userId],
      );
      const entryId = Number(entryRes.rows[0]!.id);

      await c.query(
        `INSERT INTO dev_release_publications (
           account_id, release_id, draft_title, draft_body, published_at, published_by, changelog_entry_id
         ) VALUES ($1, $2, $3, $4, now(), $5, $6)
         ON CONFLICT (account_id, release_id) DO UPDATE
           SET draft_title = EXCLUDED.draft_title,
               draft_body = EXCLUDED.draft_body,
               published_at = now(),
               published_by = EXCLUDED.published_by,
               changelog_entry_id = EXCLUDED.changelog_entry_id,
               updated_at = now()`,
        [acc, head.id, title, body, viewer.userId, entryId],
      );
    });

    return getReleasePublication(boardId, viewer);
  });
}
