// Напоминание об обновлении документации в задаче и сводка по релизу (GitLab #434).
//
// Позволяет отметить в задаче одну или несколько страниц вики (или текстовых пунктов),
// которые нужно обновить по итогам задачи. При закрытии задачи показывается мягкое
// неблокирующее напоминание, если не все пункты отмечены обновлёнными. На карточке
// релиза все отмеченные страницы агрегируются в блок «Страницы вики к обновлению».
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { assertMayChangeTask, recordReadScopeSql, recordVisibleTo, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from './intake-common.js';
import { compositionOf, releaseHeads } from './product-releases.js';
import { readScopeForRecords } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { wikiVisibleSql } from './wiki-access.js';
import { i18n, intlLocale, t as tr } from '@avateam/shared';

export const MAX_DOCS_REMINDERS_PER_TASK = 30;
export const MAX_DOC_REMINDER_TITLE_LEN = 300;
export const HIDDEN_WIKI_PAGE_TITLE = i18n('Скрытая страница вики');

export interface DocToUpdateInput {
  wikiPageId?: number | null;
  title?: string;
  updated?: boolean;
}

export interface DocToUpdateItem {
  id: number;
  wikiPageId: number | null;
  title: string;
  updated: boolean;
  updatedBy: number | null;
  updatedByName: string | null;
  updatedAt: string | null;
  wikiVisible: boolean;
}

export interface TaskDocsReminderResult {
  recordId: number;
  needsDocsUpdate: boolean;
  docsToUpdate: DocToUpdateItem[];
  pendingCount: number;
  canEdit: boolean;
}

export interface PendingDocsWarning {
  code: 'docs_update_pending';
  level: 'warning';
  /** Напоминание мягкое и никогда не блокирует закрытие задачи. */
  blocking: false;
  pendingCount: number;
  titles: string[];
  message: string;
}

export interface ReleaseDocReminderTask {
  recordId: number;
  key: string;
  title: string;
  closed: boolean;
  updated: boolean;
}

export interface ReleaseDocReminderEntry {
  wikiPageId: number | null;
  title: string;
  allUpdated: boolean;
  pendingTasksCount: number;
  totalTasksCount: number;
  wikiVisible: boolean;
  tasks: ReleaseDocReminderTask[];
}

export interface ReleaseDocsRemindersResult {
  boardId: number;
  releaseId: number;
  pendingCount: number;
  totalCount: number;
  items: ReleaseDocReminderEntry[];
}

/**
 * Чистое правило мягкого напоминания при закрытии задачи (никогда не блокирует).
 */
export function pendingDocsReminderWarning(
  items: ReadonlyArray<Pick<DocToUpdateItem, 'title' | 'updated'>>,
): PendingDocsWarning | null {
  const pending = items.filter((item) => !item.updated);
  if (pending.length === 0) return null;
  const titles = pending.map((p) => p.title.trim()).filter(Boolean);
  const preview = titles.slice(0, 3).join(', ');
  const restCount = titles.length - 3;
  const message = preview
    ? restCount > 0
      ? tr('Не забудьте обновить документацию: {v0} и ещё {v1}.', { v0: preview, v1: restCount })
      : tr('Не забудьте обновить документацию: {v0}.', { v0: preview })
    : tr('Не забудьте обновить отмеченную документацию ({v0}).', { v0: pending.length });
  return {
    code: 'docs_update_pending',
    level: 'warning',
    blocking: false,
    pendingCount: pending.length,
    titles,
    message,
  };
}

interface RawReminderRow {
  id: string;
  recordId: string;
  wikiPageId: string | null;
  title: string;
  updated: boolean;
  updatedBy: string | null;
  updatedByName: string | null;
  updatedAt: Date | string | null;
  wikiLiveTitle: string | null;
  wikiVisible: boolean | null;
}

async function assertStaff(viewer: Viewer): Promise<void> {
  if (viewer.isStaff === false) {
    throw httpError(403, tr('Напоминания о документации доступны только сотрудникам'));
  }
}

async function mayChangeTask(recordId: number, userId: number): Promise<boolean> {
  try {
    await assertMayChangeTask(recordId, userId);
    return true;
  } catch {
    return false;
  }
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return new Date(value).toISOString();
}

function mapReminderRow(row: RawReminderRow): DocToUpdateItem {
  const rawWikiId = row.wikiPageId != null ? Number(row.wikiPageId) : null;
  const hasWiki = rawWikiId != null;
  const wikiVisible = !hasWiki || row.wikiVisible === true;
  const title = !wikiVisible
    ? tr(HIDDEN_WIKI_PAGE_TITLE)
    : ((row.wikiLiveTitle ?? '').trim() || row.title.trim());

  return {
    id: Number(row.id),
    wikiPageId: wikiVisible ? rawWikiId : null,
    title,
    updated: row.updated === true,
    updatedBy: row.updatedBy != null ? Number(row.updatedBy) : null,
    updatedByName: row.updated ? ((row.updatedByName ?? '').trim() || null) : null,
    updatedAt: row.updated ? isoOrNull(row.updatedAt) : null,
    wikiVisible,
  };
}

export async function getTaskDocsReminder(recordId: number, viewer: Viewer): Promise<TaskDocsReminderResult> {
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await recordVisibleTo(recordId, viewer))) {
      throw httpError(404, tr('Задача не найдена'));
    }
    const acc = await accountId();
    const wikiVis = wikiVisibleSql('wp.id', '$1', viewer);
    const [res, editable] = await Promise.all([
      pool.query<RawReminderRow>(
        `SELECT dr.id,
                dr.record_id AS "recordId",
                dr.wiki_page_id AS "wikiPageId",
                dr.title,
                dr.updated,
                dr.updated_by AS "updatedBy",
                ${displayNameSql('u')} AS "updatedByName",
                dr.updated_at AS "updatedAt",
                CASE WHEN wp.id IS NOT NULL AND ${wikiVis} THEN wp.title ELSE NULL END AS "wikiLiveTitle",
                CASE WHEN dr.wiki_page_id IS NULL THEN true
                     WHEN wp.id IS NOT NULL AND ${wikiVis} THEN true
                     ELSE false END AS "wikiVisible"
           FROM dev_task_doc_reminders dr
           LEFT JOIN users u ON u.id = dr.updated_by
           LEFT JOIN dev_wiki_pages wp ON wp.id = dr.wiki_page_id AND wp.account_id = dr.account_id AND wp.space = 'wiki'
          WHERE dr.account_id = $1 AND dr.record_id = $2
          ORDER BY dr.id`,
        [acc, recordId],
      ),
      viewer.isStaff === false ? Promise.resolve(false) : mayChangeTask(recordId, viewer.userId),
    ]);

    const docsToUpdate = res.rows.map(mapReminderRow);
    const pendingCount = docsToUpdate.filter((d) => !d.updated).length;
    return {
      recordId,
      needsDocsUpdate: docsToUpdate.length > 0,
      docsToUpdate,
      pendingCount,
      canEdit: editable,
    };
  });
}

interface NormalizedDocEntry {
  wikiPageId: number | null;
  title: string;
  updated: boolean;
}

export async function saveTaskDocsReminder(
  recordId: number,
  docsToUpdate: readonly DocToUpdateInput[],
  viewer: Viewer,
): Promise<TaskDocsReminderResult> {
  await assertStaff(viewer);
  if (docsToUpdate.length > MAX_DOCS_REMINDERS_PER_TASK) {
    throw httpError(400, tr('Можно указать не более {v0} страниц документации на задачу', { v0: MAX_DOCS_REMINDERS_PER_TASK }));
  }

  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await recordVisibleTo(recordId, viewer))) {
      throw httpError(404, tr('Задача не найдена'));
    }
    await assertMayChangeTask(recordId, viewer.userId);

    const acc = await accountId();
    const requestedWikiIds = [...new Set(
      docsToUpdate
        .map((d) => d.wikiPageId)
        .filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0),
    )];

    const visibleWikiTitles = new Map<number, string>();
    if (requestedWikiIds.length > 0) {
      const wikiVis = wikiVisibleSql('wp.id', '$1', viewer);
      const { rows: wikiRows } = await pool.query<{ id: string; title: string }>(
        `SELECT wp.id, wp.title
           FROM dev_wiki_pages wp
          WHERE wp.account_id = $1
            AND wp.space = 'wiki'
            AND wp.id = ANY($2::bigint[])
            AND ${wikiVis}`,
        [acc, requestedWikiIds],
      );
      for (const r of wikiRows) {
        visibleWikiTitles.set(Number(r.id), r.title);
      }
      const missing = requestedWikiIds.filter((id) => !visibleWikiTitles.has(id));
      if (missing.length > 0) {
        throw httpError(404, tr('Указанная страница вики не найдена или недоступна'));
      }
    }

    // Нормализация и дедупликация входного списка.
    const seenWiki = new Set<number>();
    const seenCustom = new Set<string>();
    const normalized: NormalizedDocEntry[] = [];

    for (const item of docsToUpdate) {
      const wikiPageId = typeof item.wikiPageId === 'number' && item.wikiPageId > 0 ? item.wikiPageId : null;
      const rawTitle = (item.title ?? '').trim();
      // Синтетические замаскированные записи скрытых страниц вики, пришедшие с клиента,
      // игнорируем: настоящие скрытые ссылки в БД сохраняются нетронутыми ниже.
      const lowerRaw = rawTitle.toLowerCase();
      if (
        wikiPageId == null
        && (lowerRaw === HIDDEN_WIKI_PAGE_TITLE.toLowerCase() || lowerRaw === tr(HIDDEN_WIKI_PAGE_TITLE).toLowerCase())
      ) {
        continue;
      }
      const title = rawTitle || (wikiPageId != null ? (visibleWikiTitles.get(wikiPageId) ?? '') : '');
      if (!title) {
        throw httpError(400, tr('Укажите название документа или выберите страницу вики'));
      }
      if (title.length > MAX_DOC_REMINDER_TITLE_LEN) {
        throw httpError(400, tr('Название пункта документации длиннее {v0} символов', { v0: MAX_DOC_REMINDER_TITLE_LEN }));
      }
      if (wikiPageId != null) {
        if (seenWiki.has(wikiPageId)) continue;
        seenWiki.add(wikiPageId);
      } else {
        const key = title.toLowerCase();
        if (seenCustom.has(key)) continue;
        seenCustom.add(key);
      }
      normalized.push({ wikiPageId, title, updated: item.updated === true });
    }

    await tx(async (c) => {
      const wikiVis = wikiVisibleSql('wp.id', '$1', viewer);
      const existingRes = await c.query<{
        id: string;
        wikiPageId: string | null;
        title: string;
        updated: boolean;
        updatedBy: string | null;
        updatedAt: Date | null;
        wikiVisible: boolean;
      }>(
        `SELECT dr.id,
                dr.wiki_page_id AS "wikiPageId",
                dr.title,
                dr.updated,
                dr.updated_by AS "updatedBy",
                dr.updated_at AS "updatedAt",
                CASE WHEN dr.wiki_page_id IS NULL THEN true
                     WHEN wp.id IS NOT NULL AND ${wikiVis} THEN true
                     ELSE false END AS "wikiVisible"
           FROM dev_task_doc_reminders dr
           LEFT JOIN dev_wiki_pages wp
             ON wp.id = dr.wiki_page_id
            AND wp.account_id = dr.account_id
            AND wp.space = 'wiki'
          WHERE dr.account_id = $1 AND dr.record_id = $2
          FOR UPDATE OF dr`,
        [acc, recordId],
      );
      const visibleRowIds: number[] = [];
      const prevByKey = new Map<string, { updated: boolean; updatedBy: number | null; updatedAt: Date | null }>();
      for (const r of existingRes.rows) {
        // Строки, привязанные к скрытым от зрителя страницам вики, не трогаем.
        const isVisibleRow = r.wikiPageId == null || r.wikiVisible === true;
        if (!isVisibleRow) continue;
        visibleRowIds.push(Number(r.id));
        const k = r.wikiPageId != null ? `w:${Number(r.wikiPageId)}` : `t:${r.title.trim().toLowerCase()}`;
        prevByKey.set(k, {
          updated: r.updated === true,
          updatedBy: r.updatedBy != null ? Number(r.updatedBy) : null,
          updatedAt: r.updatedAt,
        });
      }

      if (visibleRowIds.length > 0) {
        await c.query(
          `DELETE FROM dev_task_doc_reminders
            WHERE account_id = $1 AND record_id = $2 AND id = ANY($3::bigint[])`,
          [acc, recordId, visibleRowIds],
        );
      }

      for (const entry of normalized) {
        const k = entry.wikiPageId != null ? `w:${entry.wikiPageId}` : `t:${entry.title.toLowerCase()}`;
        const prev = prevByKey.get(k);
        const keepPrevStamp = entry.updated && prev?.updated === true && prev.updatedAt != null;
        const updatedBy = entry.updated ? (keepPrevStamp ? prev!.updatedBy : viewer.userId) : null;
        const updatedAt = entry.updated ? (keepPrevStamp ? prev!.updatedAt : new Date()) : null;

        await c.query(
          `INSERT INTO dev_task_doc_reminders (
             account_id, record_id, wiki_page_id, title, updated, updated_by, updated_at, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [acc, recordId, entry.wikiPageId, entry.title, entry.updated, updatedBy, updatedAt, viewer.userId],
        );
      }
    });

    return getTaskDocsReminder(recordId, viewer);
  });
}

/**
 * Сводка «Страницы вики к обновлению» по всем видимым задачам релиза (GitLab #434).
 * Возвращает null, если доска не является видимым релизом продукта.
 */
export async function readReleaseDocsReminders(
  viewer: Viewer,
  boardId: number,
): Promise<ReleaseDocsRemindersResult | null> {
  if (viewer.isStaff === false) return null;
  return runWithActorPermissions(viewer.userId, async () => {
    const head = (await releaseHeads(viewer, { boardIds: [boardId] }))[0];
    if (!head) return null;

    const acc = await accountId();
    const pairs = await compositionOf([head], acc);
    const recordIds = [...new Set(pairs.map((p) => p.recordId))];
    if (!recordIds.length) {
      return { boardId, releaseId: head.id, pendingCount: 0, totalCount: 0, items: [] };
    }

    const params: unknown[] = [acc, recordIds];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, recordIds));
    const { rows: taskRows } = await pool.query<{
      id: string;
      title: string | null;
      open: boolean;
    }>(
      `SELECT r.id, r.title, ${RECORD_OPEN_SQL} AS open
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1
          AND r.id = ANY($2::bigint[])
          AND r.deleted_at IS NULL
          AND ${NOT_DUPLICATE_SQL}
          ${scope}
        ORDER BY r.id`,
      params,
    );

    if (!taskRows.length) {
      return { boardId, releaseId: head.id, pendingCount: 0, totalCount: 0, items: [] };
    }

    const visibleTaskIds = taskRows.map((t) => Number(t.id));
    const taskMap = new Map(taskRows.map((t) => [Number(t.id), {
      title: (t.title ?? '').trim() || `#${Number(t.id)}`,
      closed: !t.open,
    }]));

    const wikiVis = wikiVisibleSql('wp.id', '$1', viewer);
    const { rows: reminderRows } = await pool.query<RawReminderRow>(
      `SELECT dr.id,
              dr.record_id AS "recordId",
              dr.wiki_page_id AS "wikiPageId",
              dr.title,
              dr.updated,
              dr.updated_by AS "updatedBy",
              NULL AS "updatedByName",
              dr.updated_at AS "updatedAt",
              CASE WHEN wp.id IS NOT NULL AND ${wikiVis} THEN wp.title ELSE NULL END AS "wikiLiveTitle",
              CASE WHEN dr.wiki_page_id IS NULL THEN true
                   WHEN wp.id IS NOT NULL AND ${wikiVis} THEN true
                   ELSE false END AS "wikiVisible"
         FROM dev_task_doc_reminders dr
         LEFT JOIN dev_wiki_pages wp ON wp.id = dr.wiki_page_id AND wp.account_id = dr.account_id AND wp.space = 'wiki'
        WHERE dr.account_id = $1
          AND dr.record_id = ANY($2::bigint[])
        ORDER BY dr.id`,
      [acc, visibleTaskIds],
    );

    if (!reminderRows.length) {
      return { boardId, releaseId: head.id, pendingCount: 0, totalCount: 0, items: [] };
    }

    const affectedTaskIds = [...new Set(reminderRows.map((r) => Number(r.recordId)))];
    const keyMap = await projectKeysOfRecords(affectedTaskIds, acc);
    const keyOf = taskKeyFormatter(keyMap);

    const groups = new Map<string, ReleaseDocReminderEntry>();
    for (const row of reminderRows) {
      const mapped = mapReminderRow(row);
      const taskId = Number(row.recordId);
      const taskInfo = taskMap.get(taskId);
      if (!taskInfo) continue;

      const groupKey = !mapped.wikiVisible
        ? `hidden:${row.id}`
        : mapped.wikiPageId != null
          ? `wiki:${mapped.wikiPageId}`
          : `custom:${mapped.title.toLowerCase()}`;

      let entry = groups.get(groupKey);
      if (!entry) {
        entry = {
          wikiPageId: mapped.wikiPageId,
          title: mapped.title,
          allUpdated: true,
          pendingTasksCount: 0,
          totalTasksCount: 0,
          wikiVisible: mapped.wikiVisible,
          tasks: [],
        };
        groups.set(groupKey, entry);
      }

      entry.tasks.push({
        recordId: taskId,
        key: keyOf(taskId),
        title: taskInfo.title,
        closed: taskInfo.closed,
        updated: mapped.updated,
      });
      entry.totalTasksCount += 1;
      if (!mapped.updated) {
        entry.pendingTasksCount += 1;
        entry.allUpdated = false;
      }
    }

    const items = [...groups.values()].sort((a, b) =>
      Number(a.allUpdated) - Number(b.allUpdated)
      || b.pendingTasksCount - a.pendingTasksCount
      || a.title.localeCompare(b.title, intlLocale()));

    const pendingCount = items.filter((i) => !i.allUpdated).length;
    return {
      boardId,
      releaseId: head.id,
      pendingCount,
      totalCount: items.length,
      items,
    };
  });
}
