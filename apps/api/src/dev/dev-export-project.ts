// Выгрузка проекта целиком: Задачи, Вехи, Статьи вики, Время (GitLab #347).
// Строго соблюдает RBAC проекта, права на поля задач и права видимости вики.

import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { getRecord, recordReadScopeSql, type Viewer } from '../records.js';
import { isManagerRole } from '../record-rights.js';
import { csvDate, csvDateTime } from '../record-csv.js';
import { displayNameSql } from '../user-name.js';
import { userTimezone } from '../user-timezone.js';
import { decodeHtmlEntities } from '../html-entities.js';
import { helpdeskTeamAccessSql } from '../helpdesk/knowledge-access.js';
import { notHiddenSql, readScopeOf } from './project-access.js';
import { wikiVisibleSql } from './wiki-access.js';
import type { CellValue, ExportSheet } from './xlsx-writer.js';
import {
  ASSIGNEES_AGG_SQL,
  assertExportLimit,
  buildTasksSheet,
  finalizeExport,
  loadTaskFieldContext,
  MAX_EXPORT_ROWS,
  type ExportFileResult,
  type ExportFormat,
  type TaskQueryRow,
} from './dev-export.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { t } from '@avateam/shared';

export type ProjectExportSection = 'all' | 'tasks' | 'milestones' | 'wiki' | 'time';

const MAX_WIKI_PAGES = 1000;
const MAX_XLSX_TEXT = 32767;

function wikiBlocksToPlainText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  const parts: string[] = [];
  for (const b of blocks) {
    if (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text') {
      const html = (b as { html?: unknown }).html;
      if (typeof html === 'string' && html.trim()) {
        const plain = html
          .replace(/<\/(p|div|li|h[1-6]|tr|blockquote|pre)>/gi, '\n')
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&[#a-z0-9]+;/gi, (m) => decodeHtmlEntities(m))
          .replace(/[ \t]+/g, ' ')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        if (plain) parts.push(plain);
      }
    }
  }
  return parts.join('\n\n');
}

/** Выгрузить проект целиком: Задачи, Вехи, Вики, Время (XLSX — 4 листа, CSV — секции). */
export async function exportProjectFull(
  projectId: number,
  format: ExportFormat,
  viewer: Viewer,
  section: ProjectExportSection = 'all',
): Promise<ExportFileResult> {
  const project = await getRecord(projectId, viewer);
  if (!project || project.objectTypeKey !== 'project') {
    throw Object.assign(new Error('Проект не найден'), { status: 404 });
  }
  const projectTitle = String(project.title ?? `Проект-${projectId}`);
  const selected = format === 'csv' ? section : 'all';
  const include = (name: Exclude<ProjectExportSection, 'all'>) => selected === 'all' || selected === name;
  const acc = await accountId();
  const [ctx, tz, visibility] = await Promise.all([
    loadTaskFieldContext(viewer),
    userTimezone(viewer.userId),
    readScopeOf(viewer),
  ]);

  // 1. Задачи проекта (по project_id или доскам проекта), строго под recordReadScopeSql.
  const taskParams: unknown[] = [acc, projectId];
  const taskReadScope = recordReadScopeSql(viewer, taskParams, visibility);
  const taskWhere = `WHERE r.account_id = $1 AND ot.key = 'task' AND r.deleted_at IS NULL
        AND (
          r.project_id = $2
          OR EXISTS (
            SELECT 1 FROM record_locations l
            JOIN boards b ON b.id = l.board_id AND b.account_id = $1 AND b.archived_at IS NULL
            WHERE l.record_id = r.id AND b.project_id = $2
          )
        )
        ${taskReadScope}`;
  const taskRows = include('tasks') ? (await pool.query<TaskQueryRow>(
    `SELECT DISTINCT ON (r.id)
            r.id, r.object_type_id AS "objectTypeId", r.title,
            s.name AS "statusName", s.key AS "statusKey", p.title AS "projectName",
            r.data, r.due_at AS "dueAt", r.created_at AS "createdAt", ${ASSIGNEES_AGG_SQL}
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN records p ON p.id = r.project_id AND p.account_id = r.account_id AND p.deleted_at IS NULL
      ${taskWhere}
      ORDER BY r.id DESC
      LIMIT $${taskParams.length + 1}`,
    [...taskParams, MAX_EXPORT_ROWS + 1],
  )).rows : [];
  assertExportLimit('Задачи', taskRows.length);

  // Для полного проекта связываем разделы с выгруженными задачами. В отдельном
  // CSV проверяем видимость в БД, без загрузки карточек и лимита листа «Задачи».
  const linkedTasks = selected === 'all'
    ? { params: [acc, taskRows.map(row => Number(row.id))], match: '= ANY($2::bigint[])' }
    : {
        params: taskParams,
        match: `IN (
          SELECT r.id FROM records r
          JOIN object_types ot ON ot.id = r.object_type_id
          ${taskWhere}
        )`,
      };
  const tasksSheet = buildTasksSheet('Задачи', taskRows, ctx, tz, 'list',
    await projectKeysOfRecords(taskRows.map((r) => Number(r.id))));

  // Доски проекта (нужны для вех и поиска связанных вики-статей).
  const boardParams: unknown[] = [acc, projectId];
  const boardHidden = notHiddenSql('b.project_id', visibility.hiddenIds ?? [], boardParams);
  const projectBoards = (await pool.query<{
    id: number | string; name: string; kind: string; closedAt: Date | string | null; endsOn: string | null;
  }>(
    `SELECT b.id, b.name, b.kind, b.closed_at AS "closedAt", to_char(b.ends_on, 'YYYY-MM-DD') AS "endsOn"
       FROM boards b
      WHERE b.account_id = $1 AND b.project_id = $2 AND b.archived_at IS NULL AND ${boardHidden}
      ORDER BY b.position, b.id`,
    boardParams,
  )).rows;
  const projectBoardIds = projectBoards.map((b) => Number(b.id));
  const milestoneBoards = projectBoards.filter((b) => b.kind === 'milestones');

  // 2. Вехи (доски kind = 'milestones' + карточки вех с RBAC-счётом видимых подзадач).
  const milestoneRows: CellValue[][] = [];
  if (include('milestones') && milestoneBoards.length > 0) {
    const msBoardIds = milestoneBoards.map((b) => Number(b.id));
    const msParams: unknown[] = [acc, msBoardIds];
    const msScope = recordReadScopeSql(viewer, msParams, visibility);
    const msCards = (await pool.query<{
      boardId: number | string; boardName: string; boardClosedAt: Date | string | null;
      id: number | string; title: string; statusName: string | null; dueAt: Date | string | null;
      totalKids: number | string; doneKids: number | string;
    }>(
      `WITH vis_kids AS (
         SELECT r.id, r.parent_id, cs.active
           FROM records r
           LEFT JOIN statuses cs ON cs.id = r.status_id
          WHERE r.account_id = $1 AND r.deleted_at IS NULL AND r.parent_id IS NOT NULL ${msScope}
       ),
       kid_agg AS (
         SELECT parent_id, COUNT(*)::int AS total_kids,
                COUNT(*) FILTER (WHERE active = false)::int AS done_kids
           FROM vis_kids GROUP BY parent_id
       )
       SELECT b.id AS "boardId", b.name AS "boardName", b.closed_at AS "boardClosedAt",
              r.id, r.title, s.name AS "statusName", r.due_at AS "dueAt",
              COALESCE(ka.total_kids, 0) AS "totalKids", COALESCE(ka.done_kids, 0) AS "doneKids"
         FROM boards b
         JOIN record_locations l ON l.board_id = b.id AND l.account_id = $1
         JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
         LEFT JOIN statuses s ON s.id = r.status_id
         LEFT JOIN kid_agg ka ON ka.parent_id = r.id
        WHERE b.account_id = $1 AND b.id = ANY($2::bigint[]) AND r.parent_id IS NULL ${msScope}
        ORDER BY b.position, b.id, r.id`,
      msParams,
    )).rows;

    const boardsWithCards = new Set<number>();
    const msKey = taskKeyFormatter(await projectKeysOfRecords(msCards.map((c) => Number(c.id))));
    for (const c of msCards) {
      boardsWithCards.add(Number(c.boardId));
      const total = Number(c.totalKids ?? 0);
      const done = Number(c.doneKids ?? 0);
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      milestoneRows.push([
        c.boardName, msKey(Number(c.id)), c.title,
        c.statusName ?? (c.boardClosedAt ? 'Закрыт' : 'Открыт'),
        csvDateTime(c.dueAt, tz), total, done, Math.max(0, total - done), pct,
      ]);
    }
    for (const b of milestoneBoards) {
      if (boardsWithCards.has(Number(b.id))) continue;
      milestoneRows.push([b.name, '', b.name, b.closedAt ? 'Закрыт' : 'Открыт', csvDate(b.endsOn), 0, 0, 0, 0]);
    }
  }
  const milestonesSheet: ExportSheet = {
    name: 'Вехи',
    headers: ['Релиз / Доска вех', 'Ключ', 'Веха', 'Статус', 'Срок', 'Всего задач', 'Закрыто', 'Открыто', 'Прогресс, %'],
    rows: milestoneRows,
  };

  // 3. Статьи вики, связанные с проектом / его задачами / его досками (строго под wikiVisibleSql).
  const wikiRows: CellValue[][] = [];
  if (include('wiki') && viewer.isStaff) {
    const checkTeam = !isManagerRole(viewer.role);
    const wikiParams: unknown[] = [...linkedTasks.params];
    const projectParam = `$${wikiParams.push(projectId)}`;
    const boardsParam = `$${wikiParams.push(projectBoardIds)}::bigint[]`;
    const teamParam = checkTeam ? `$${wikiParams.push(viewer.userId)}` : null;
    const spaceAccess = checkTeam ? `(p.space = 'wiki' OR ${helpdeskTeamAccessSql('$1', teamParam!)})` : 'TRUE';
    const pages = (await pool.query<{
      id: number | string; title: string; kind: string; space: string;
      updatedAt: Date | string; authorName: string | null; blocks: unknown;
    }>(
      `SELECT DISTINCT ON (p.id)
              p.id, p.title, p.kind, p.space, p.updated_at AS "updatedAt",
              ${displayNameSql('u')} AS "authorName", p.blocks
         FROM dev_wiki_pages p
         LEFT JOIN users u ON u.id = p.created_by
        WHERE p.account_id = $1 AND p.archived_at IS NULL
          AND ${wikiVisibleSql('p.id', '$1', viewer)} AND ${spaceAccess}
          AND (
            EXISTS (
              SELECT 1 FROM dev_wiki_links l
               WHERE l.account_id = $1 AND l.from_page_id = p.id
                 AND (l.to_record_id = ${projectParam} OR l.to_record_id ${linkedTasks.match})
            )
            OR (
              array_length(${boardsParam}, 1) IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM jsonb_array_elements(p.blocks) el
                 WHERE el->>'type' = 'board' AND (el->>'boardId') ~ '^[0-9]+$'
                   AND (el->>'boardId')::bigint = ANY(${boardsParam})
              )
            )
          )
        ORDER BY p.id
        LIMIT $${wikiParams.push(MAX_WIKI_PAGES + 1)}`,
      wikiParams,
    )).rows;

    assertExportLimit('Вики', pages.length, MAX_WIKI_PAGES);
    for (const p of pages) {
      const text = wikiBlocksToPlainText(p.blocks);
      if (format === 'xlsx' && text.length > MAX_XLSX_TEXT) {
        throw Object.assign(new Error(t('В разделе «Вики» статья №{v0} длиннее {v1} символов. Выберите CSV для выгрузки полного текста.', { v0: p.id, v1: MAX_XLSX_TEXT })), { status: 422 });
      }
      wikiRows.push([
        Number(p.id), p.title, p.kind === 'folder' ? 'Папка' : 'Статья',
        p.space === 'helpdesk' ? 'Поддержка' : 'Вики',
        p.authorName ?? '', csvDateTime(p.updatedAt, tz), text,
      ]);
    }
  }
  const wikiSheet: ExportSheet = {
    name: 'Вики',
    headers: ['ID', 'Заголовок', 'Тип', 'Пространство', 'Автор', 'Обновлена', 'Текст'],
    rows: wikiRows,
  };

  // 4. Учёт времени по видимым задачам проекта.
  const timeRows: CellValue[][] = [];
  if (include('time')) {
    const entries = (await pool.query<{
      recordId: number | string; taskTitle: string; userName: string;
      minutes: number | string; spentOn: string; note: string;
    }>(
      `SELECT t.record_id AS "recordId", r.title AS "taskTitle", ${displayNameSql('u')} AS "userName",
              t.minutes, to_char(t.spent_on, 'YYYY-MM-DD') AS "spentOn", t.note
         FROM time_entries t
         JOIN records r ON r.id = t.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
         JOIN users u ON u.id = t.user_id
        WHERE t.account_id = $1 AND t.record_id ${linkedTasks.match}
        ORDER BY t.spent_on DESC, t.id DESC
        LIMIT $${linkedTasks.params.length + 1}`,
      [...linkedTasks.params, MAX_EXPORT_ROWS + 1],
    )).rows;

    assertExportLimit('Время', entries.length);
    const timeKey = taskKeyFormatter(await projectKeysOfRecords(entries.map((e) => Number(e.recordId))));
    for (const e of entries) {
      const mins = Number(e.minutes);
      const hours = Math.round((mins / 60) * 100) / 100;
      timeRows.push([timeKey(Number(e.recordId)), e.taskTitle, e.userName, mins, hours, csvDate(e.spentOn), e.note ?? '']);
    }
  }
  const timeSheet: ExportSheet = {
    name: 'Время',
    headers: ['Ключ', 'Задача', 'Сотрудник', 'Минуты', 'Часы', 'Дата', 'Комментарий'],
    rows: timeRows,
  };

  const allSheets: Record<Exclude<ProjectExportSection, 'all'>, ExportSheet> = {
    tasks: tasksSheet, milestones: milestonesSheet, wiki: wikiSheet, time: timeSheet,
  };
  const chosenSheets = selected !== 'all'
    ? [allSheets[selected]]
    : [tasksSheet, milestonesSheet, wikiSheet, timeSheet];

  return finalizeExport(chosenSheets, format, `Проект ${projectTitle}`, format === 'csv' && section === 'all');
}
