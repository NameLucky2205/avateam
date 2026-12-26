// Выгрузка видов «Разработки» в XLSX/CSV с соблюдением RBAC и прав на поля (GitLab #347).

import { disciplineLabel, i18n, t, withoutRetiredFields } from '@avateam/shared';
import { reportSliceSql, type ReportFilter } from './report-slice.js';
import { pool } from '../db.js';
import { accountId, getObjectTypeByKey, type FieldRow } from '../metamodel.js';
import {
  applyFieldViewRules,
  assertNoHiddenFields,
  fieldRuleCache,
  hiddenKeysOf,
  type FieldRuleMap,
} from '../permissions.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { csvDateTime, fieldCell } from '../record-csv.js';
import { displayNameSql } from '../user-name.js';
import { userTimezone } from '../user-timezone.js';
import { escapeLike } from '../sql-like.js';
import type { TaskViewOptions } from '../task-view-scope.js';
import { assertBoardAccess, boardCardScopeSql } from './boards.js';
import { readScopeOf } from './project-access.js';
import { normalizeTaskResolution, TASK_RESOLUTION_LABELS } from './task-resolution.js';
import {
  buildSafeCsv,
  buildXlsx,
  exportDownloadFilename,
  type CellValue,
  type ExportSheet,
} from './xlsx-writer.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';

export { exportProjectFull, type ProjectExportSection } from './dev-export-project.js';

export type ExportFormat = 'xlsx' | 'csv';

export interface ExportFileResult {
  format: ExportFormat;
  contentType: string;
  filename: string;
  body: Buffer;
}

export interface TaskExportFilters extends TaskViewOptions {
  q?: string;
  assigneeId?: number;
  assigneeIds?: number[];
  statusKey?: string;
  severity?: string;
  blocked?: 'all' | 'blocked' | 'blocking';
  overdue?: boolean;
  columnId?: number;
  projectId?: number;
  boardId?: number;
  release?: string;
  scope?: 'mine' | 'all';
  /** Срез отчёта: выгрузка отдаёт те же задачи, что на экране отчёта. */
  report?: ReportFilter;
}

export const MAX_EXPORT_ROWS = 5000;
const MAX_ASSIGNEE_FILTER_IDS = 50;

/** Неполный или пустой фильтр нельзя превращать в запрос ко всем задачам. */
export function parseExportAssigneeIds(raw: string | undefined, single?: number): number[] | undefined {
  if (raw === undefined) return undefined;
  if (single != null) {
    throw Object.assign(new Error('Укажите один фильтр исполнителей'), { status: 400 });
  }
  const parts = raw.split(',');
  if (parts.length > MAX_ASSIGNEE_FILTER_IDS) {
    throw Object.assign(new Error(t('Выберите не более {v0} исполнителей для выгрузки', { v0: MAX_ASSIGNEE_FILTER_IDS })), { status: 400 });
  }
  const ids = parts.map(part => {
    const text = part.trim();
    const id = Number(text);
    if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(id)) {
      throw Object.assign(new Error('Неверный список исполнителей. Укажите целые положительные номера через запятую'), { status: 400 });
    }
    return id;
  });
  return [...new Set(ids)];
}

/** Запросы с ограничением читают одну дополнительную строку для проверки полноты. */
export function assertExportLimit(section: string, count: number, limit = MAX_EXPORT_ROWS): void {
  if (count > limit) {
    throw Object.assign(new Error(t('В разделе «{v0}» больше {v1} строк. Файл не создан, чтобы не потерять данные.', { v0: section, v1: limit })), { status: 422 });
  }
}

function selectionJoin(cardIds: readonly number[] | undefined, params: unknown[]): string {
  if (cardIds === undefined) return '';
  const ids = [...new Set(cardIds)];
  assertExportLimit('Задачи', ids.length);
  return `JOIN unnest($${params.push(ids)}::bigint[]) WITH ORDINALITY AS picked(id, pos) ON picked.id = r.id`;
}

interface DevStandardCol {
  key: string;
  label: string;
  format: (val: unknown) => CellValue;
}

const PRIORITY_LABELS: Readonly<Record<string, string>> = {
  '1': i18n('Высокий'),
  '2': i18n('Средний'),
  '3': i18n('Низкий'),
};

const STANDARD_DEV_COLS: readonly DevStandardCol[] = [
  { key: 'priority', label: i18n('Приоритет'), format: (v) => (v == null || v === '' ? '' : (PRIORITY_LABELS[String(v)] ? t(PRIORITY_LABELS[String(v)]!) : String(v))) },
  { key: 'severity', label: i18n('Серьёзность'), format: (v) => (v == null ? '' : String(v)) },
  { key: 'component', label: i18n('Компонент'), format: (v) => (v == null ? '' : String(v)) },
  { key: 'environment', label: i18n('Окружение'), format: (v) => (v == null ? '' : String(v)) },
  { key: 'discipline', label: i18n('Направление'), format: (v) => (v == null ? '' : disciplineLabel(v) === '—' ? String(v) : t(disciplineLabel(v))) },
  {
    key: 'resolution',
    label: i18n('Итог'),
    format: (v) => {
      const norm = normalizeTaskResolution(v);
      return norm ? t(TASK_RESOLUTION_LABELS[norm]) : (v == null ? '' : String(v));
    },
  },
  { key: 'foundInRelease', label: i18n('Найдено в'), format: (v) => (v == null ? '' : String(v)) },
  { key: 'fixedInRelease', label: i18n('Исправлено в'), format: (v) => (v == null ? '' : String(v)) },
  {
    key: 'estimate',
    label: i18n('Оценка'),
    format: (v) => {
      if (v == null || v === '') return '';
      const n = Number(v);
      return Number.isFinite(n) ? n : String(v);
    },
  },
];

const STANDARD_DEV_KEY_SET = new Set(STANDARD_DEV_COLS.map((c) => c.key));

export interface TaskAssignee {
  name?: string | null;
  role?: string | null;
}

export interface TaskQueryRow {
  id: number | string;
  objectTypeId: number | string;
  title: string;
  statusName: string | null;
  statusKey: string | null;
  columnName?: string | null;
  projectName?: string | null;
  data: Record<string, unknown> | null;
  dueAt: Date | string | null;
  createdAt: Date | string | null;
  assignees: TaskAssignee[];
}

export interface TaskFieldContext {
  taskOtId: number | null;
  rules: FieldRuleMap;
  hiddenKeys: Set<string>;
  visibleStandardCols: readonly DevStandardCol[];
  visibleCustomFields: readonly FieldRow[];
}

/** Загрузить права на поля задач для роли смотрящего и отсечь скрытые колонки. */
export async function loadTaskFieldContext(viewer: Viewer): Promise<TaskFieldContext> {
  const taskOt = await getObjectTypeByKey('task');
  const getRules = fieldRuleCache(viewer.role);
  const rules = taskOt ? await getRules(taskOt.id) : new Map();
  const hiddenKeys = hiddenKeysOf(rules);
  const visibleStandardCols = STANDARD_DEV_COLS.filter((c) => !hiddenKeys.has(c.key));
  const rawFields = taskOt ? (withoutRetiredFields(taskOt).fields as FieldRow[]) : [];
  const visibleCustomFields = rawFields.filter(
    (f) => !f.key.startsWith('_') && !STANDARD_DEV_KEY_SET.has(f.key) && !hiddenKeys.has(f.key),
  );
  return { taskOtId: taskOt?.id ?? null, rules, hiddenKeys, visibleStandardCols, visibleCustomFields };
}

function deadlineSource(data: Record<string, unknown>, dueAt: TaskQueryRow['dueAt']): string {
  const issue = data._gitlabIssue as { deadline?: { syncedDueAt?: string | null; conflict?: boolean; needsReview?: boolean } } | undefined;
  const state = issue?.deadline;
  if (state?.needsReview) return t('ERP · сверьте срок с GitLab');
  if (state?.conflict) return t('ERP · расхождение с GitLab');
  const current = dueAt == null ? null : new Date(dueAt).toISOString();
  if (state && state.syncedDueAt === current) return 'GitLab';
  return current || state ? 'ERP' : '';
}

/** Собрать лист задач с применением applyFieldViewRules к каждой строке. */
export function buildTasksSheet(
  sheetName: string,
  rows: readonly TaskQueryRow[],
  ctx: TaskFieldContext,
  tz: string,
  mode: 'board' | 'list',
  /** Ключи проектов записей; без них — общий ключ. */
  projectKeys: ReadonlyMap<number, string> = new Map(),
): ExportSheet {
  const keyOf = taskKeyFormatter(projectKeys);
  const headers: string[] = [
    t('Ключ'), t('Название'), t('Статус'), mode === 'board' ? t('Колонка') : t('Проект'), t('Исполнители'),
    ...ctx.visibleStandardCols.map((c) => t(c.label)),
    t('Срок'), t('Источник срока'), t('Создана'),
    ...ctx.visibleCustomFields.map((f) => f.name || f.key),
  ];

  const dataRows: CellValue[][] = rows.map((row) => {
    const safeData = applyFieldViewRules(ctx.rules, row.data);
    const assignees = (Array.isArray(row.assignees) ? row.assignees as Array<{ name?: string | null; role?: string | null }> : [])
      .filter((a) => !a.role || a.role === 'assignee')
      .map((a) => (a.name ?? '').trim())
      .filter(Boolean)
      .join(', ');
    return [
      keyOf(Number(row.id)),
      row.title ?? '',
      row.statusName ?? row.statusKey ?? '',
      mode === 'board' ? (row.columnName ?? '') : (row.projectName ?? ''),
      assignees,
      ...ctx.visibleStandardCols.map((col) => col.format(safeData[col.key])),
      csvDateTime(row.dueAt, tz),
      deadlineSource(safeData, row.dueAt),
      csvDateTime(row.createdAt, tz),
      ...ctx.visibleCustomFields.map((f) => fieldCell(f, safeData[f.key], tz)),
    ];
  });

  return { name: sheetName, headers, rows: dataRows };
}

function appendCommonTaskFilters(
  filters: TaskExportFilters,
  params: unknown[],
  hiddenKeys: ReadonlySet<string>,
  viewer: Viewer,
): string {
  const clauses: string[] = [];
  if (filters.severity) {
    assertNoHiddenFields(['severity'], hiddenKeys);
    clauses.push(`AND lower(btrim(COALESCE(r.data->>'severity', ''))) = lower(btrim($${params.push(filters.severity)}))`);
  }
  if (filters.report) {
    const slice = reportSliceSql(filters.report);
    if (slice) {
      assertNoHiddenFields(['discipline'], hiddenKeys);
      clauses.push(slice);
    }
  }
  if (filters.release) {
    assertNoHiddenFields(['fixedInRelease', 'foundInRelease'], hiddenKeys);
    const p = `$${params.push(filters.release)}`;
    clauses.push(`AND (btrim(COALESCE(r.data->>'fixedInRelease', '')) = btrim(${p}) OR btrim(COALESCE(r.data->>'foundInRelease', '')) = btrim(${p}))`);
  }
  if (filters.q && filters.q.trim()) {
    const raw = filters.q.trim();
    const numMatch = /^(?:AVA-|#)?(\d+)$/i.exec(raw);
    const likeParam = `$${params.push(`%${escapeLike(raw)}%`)}`;
    if (numMatch) {
      const idParam = `$${params.push(Number(numMatch[1]))}::bigint`;
      clauses.push(`AND (r.id = ${idParam} OR r.title ILIKE ${likeParam} ESCAPE '\\')`);
    } else {
      clauses.push(`AND r.title ILIKE ${likeParam} ESCAPE '\\'`);
    }
  }
  const assigneeList = filters.assigneeIds?.length
    ? filters.assigneeIds
    : (filters.assigneeId != null ? [filters.assigneeId] : []);
  if (assigneeList.length > 0) {
    const p = `$${params.push(assigneeList)}::bigint[]`;
    clauses.push(`AND EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.user_id = ANY(${p}))`);
  }
  if (filters.statusKey && filters.statusKey.trim()) {
    clauses.push(`AND s.key = $${params.push(filters.statusKey.trim())}`);
  }
  if (filters.overdue) {
    clauses.push(`AND r.due_at IS NOT NULL AND r.due_at < now() AND s.active IS DISTINCT FROM false`);
  }
  const openBrSql = RECORD_OPEN_SQL.replace(/\br\./g, 'br.').replace(/\bs\./g, 'bs.');
  if (filters.blocked === 'blocked') {
    clauses.push(
      `AND EXISTS (SELECT 1 FROM record_links bl
         JOIN records br ON br.id = CASE WHEN bl.kind = 'blocks' THEN bl.from_id ELSE bl.to_id END
                        AND br.account_id = r.account_id AND br.deleted_at IS NULL
         LEFT JOIN statuses bs ON bs.id = br.status_id
        WHERE ((bl.kind = 'blocks' AND bl.to_id = r.id) OR (bl.kind = 'depends' AND bl.from_id = r.id))
          AND (${openBrSql}))`,
    );
  } else if (filters.blocked === 'blocking') {
    clauses.push(
      `AND EXISTS (SELECT 1 FROM record_links bl
         JOIN records br ON br.id = CASE WHEN bl.kind = 'blocks' THEN bl.to_id ELSE bl.from_id END
                        AND br.account_id = r.account_id AND br.deleted_at IS NULL
         LEFT JOIN statuses bs ON bs.id = br.status_id
        WHERE ((bl.kind = 'blocks' AND bl.from_id = r.id) OR (bl.kind = 'depends' AND bl.to_id = r.id))
          AND (${openBrSql}))`,
    );
  }
  if (filters.scope === 'mine') {
    const u = `$${params.push(viewer.userId)}::bigint`;
    clauses.push(`AND (r.author_id = ${u} OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.user_id = ${u}))`);
  }
  return clauses.join('\n');
}

export function finalizeExport(
  sheets: readonly ExportSheet[],
  format: ExportFormat,
  filenameBase: string,
  withSectionHeaders?: boolean,
): ExportFileResult {
  const filename = exportDownloadFilename(filenameBase, format);
  if (format === 'csv') {
    return {
      format,
      contentType: 'text/csv; charset=utf-8',
      filename,
      body: Buffer.from(buildSafeCsv(sheets, { withSectionHeaders }), 'utf8'),
    };
  }
  return {
    format,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename,
    body: buildXlsx(sheets),
  };
}

export const ASSIGNEES_AGG_SQL = `COALESCE(
  (SELECT json_agg(json_build_object('id', u.id, 'name', ${displayNameSql('u')}, 'role', ra.role) ORDER BY u.name, u.surname)
     FROM record_assignees ra JOIN users u ON u.id = ra.user_id
    WHERE ra.record_id = r.id),
  '[]'::json
) AS assignees`;

/** Выгрузить доску разработки с активными фильтрами в XLSX или CSV. */
export async function exportBoardView(
  boardId: number,
  format: ExportFormat,
  filters: TaskExportFilters,
  viewer: Viewer,
  cardIds?: readonly number[],
): Promise<ExportFileResult> {
  await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const board = (await pool.query<{ id: number | string; name: string }>(
    `SELECT id, name FROM boards WHERE id = $1 AND account_id = $2 AND archived_at IS NULL`,
    [boardId, acc],
  )).rows[0];
  if (!board) throw Object.assign(new Error('Доска не найдена'), { status: 404 });

  const [ctx, tz, visibility] = await Promise.all([
    loadTaskFieldContext(viewer),
    userTimezone(viewer.userId),
    readScopeOf(viewer),
  ]);

  const params: unknown[] = [acc, boardId, MAX_EXPORT_ROWS + 1, ctx.taskOtId];
  const cardScope = await boardCardScopeSql(viewer, params, filters, visibility);
  // Снимок видимых карточек только сужает серверную выборку. Пустой список
  // даёт ноль строк, повторный id не дублирует задачу, порядок берём с экрана.
  const selection = selectionJoin(cardIds, params);
  const colClause = filters.columnId != null ? `AND l.column_id = $${params.push(filters.columnId)}` : '';
  const extraFilters = appendCommonTaskFilters(filters, params, ctx.hiddenKeys, viewer);

  const { rows } = await pool.query<TaskQueryRow>(
    `SELECT r.id, r.object_type_id AS "objectTypeId", r.title,
            s.name AS "statusName", s.key AS "statusKey", c.name AS "columnName",
            r.data, r.due_at AS "dueAt", r.created_at AS "createdAt", ${ASSIGNEES_AGG_SQL}
       FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL AND r.object_type_id = $4
       ${selection}
       JOIN board_columns c ON c.id = l.column_id AND c.board_id = l.board_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE l.account_id = $1 AND l.board_id = $2
        ${colClause} ${cardScope} ${extraFilters}
      ORDER BY ${selection ? 'picked.pos' : 'c.position, l.sort_rank, r.id'}
      LIMIT $3`,
    params,
  );

  assertExportLimit('Доска', rows.length);
  const column = filters.columnId != null ? rows[0]?.columnName : null;
  const sheet = buildTasksSheet(column || board.name, rows, ctx, tz, 'board',
    await projectKeysOfRecords(rows.map((r) => Number(r.id))));
  return finalizeExport([sheet], format, column ? `${board.name} — ${column}` : board.name, false);
}

/** Выгрузить список задач / «Мои задачи» / отчёт по задачам в XLSX или CSV. */
export async function exportTasksView(
  format: ExportFormat,
  filters: TaskExportFilters,
  viewer: Viewer,
  cardIds?: readonly number[],
): Promise<ExportFileResult> {
  if (filters.boardId != null) return exportBoardView(filters.boardId, format, filters, viewer, cardIds);

  const acc = await accountId();
  const [ctx, tz, visibility] = await Promise.all([
    loadTaskFieldContext(viewer),
    userTimezone(viewer.userId),
    readScopeOf(viewer),
  ]);

  const params: unknown[] = [acc, MAX_EXPORT_ROWS + 1];
  const selection = selectionJoin(cardIds, params);
  const readScope = await boardCardScopeSql(viewer, params, filters, visibility);
  const projectScope = recordReadScopeSql(viewer, params, visibility);
  const projectClause = filters.projectId != null ? `AND r.project_id = $${params.push(filters.projectId)}` : '';
  const extraFilters = appendCommonTaskFilters(filters, params, ctx.hiddenKeys, viewer);

  const { rows } = await pool.query<TaskQueryRow>(
    `SELECT r.id, r.object_type_id AS "objectTypeId", r.title,
            s.name AS "statusName", s.key AS "statusKey", p.title AS "projectName",
            r.data, r.due_at AS "dueAt", r.created_at AS "createdAt", ${ASSIGNEES_AGG_SQL}
       FROM records r
       ${selection}
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN records p ON p.id = r.project_id AND p.account_id = r.account_id AND p.deleted_at IS NULL
         AND EXISTS (SELECT 1 FROM records r WHERE r.id = p.id ${projectScope})
      WHERE r.account_id = $1 AND ot.key = 'task' AND r.deleted_at IS NULL
        ${projectClause} ${readScope} ${extraFilters}
      ORDER BY ${selection ? 'picked.pos' : 'r.id DESC'}
      LIMIT $2`,
    params,
  );

  assertExportLimit(t('Задачи'), rows.length);
  const title = filters.scope === 'mine' ? t('Мои задачи') : t('Задачи разработки');
  const sheet = buildTasksSheet(title, rows, ctx, tz, 'list',
    await projectKeysOfRecords(rows.map((r) => Number(r.id))));
  return finalizeExport([sheet], format, title, false);
}
