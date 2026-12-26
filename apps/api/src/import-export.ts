// Импорт/экспорт записей в CSV. Свой RFC4180-парсер/сериализатор (без внешних либ).
// Экспорт уважает RBAC (listRecords) и field-level права; импорт создаёт записи через
// createRecord (та же валидация/права/события). Значения полей коэрсятся по типу поля.

import { accountTimezone, getObjectTypeByKey, type FieldRow } from './metamodel.js';
import { hiddenFieldKeys, withoutHiddenFields } from './permissions.js';
import { listRecords, checkRecordCreate, createRecord, searchRecordsByFilter, type Viewer } from './records.js';
import type { FilterGroup } from './filter.js';
import type { TaskViewOptions } from './task-view-scope.js';
import { t, withoutRetiredFields } from '@avateam/shared';
import { userTimezone } from './user-timezone.js';
import { CSV_DELIMITER, columnTarget, csvDateTime, fieldCell, localizedBuiltinColumn, parseFieldCell } from './record-csv.js';

// ─── CSV core ────────────────────────────────────────────────────────────────

/**
 * Разделитель файла — по первой строке, без учёта кавычек: «;» у выгрузки для
 * русского Excel (жучок №160), «,» — у прежних файлов.
 */
export function detectDelimiter(text: string): ',' | ';' {
  let inQuotes = false, commas = 0, semis = 0;
  for (const c of text) {
    if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (c === '\n' || c === '\r')) break;
    else if (!inQuotes && c === ',') commas += 1;
    else if (!inQuotes && c === ';') semis += 1;
  }
  return semis > commas ? ';' : ',';
}

/** Разобрать CSV в матрицу строк (учёт кавычек, экранированных "" , разделителей и переносов). */
export function parseCsv(text: string, delimiter: ',' | ';' = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  let sawField = false;
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i += 1; continue;
      }
      field += c; i += 1; continue;
    }
    if (c === '"') { inQuotes = true; sawField = true; i += 1; continue; }
    if (c === delimiter) { row.push(field); field = ''; sawField = true; i += 1; continue; }
    if (c === '\r') { i += 1; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; sawField = false; i += 1; continue; }
    field += c; sawField = true; i += 1;
  }
  if (sawField || field.length || row.length) { row.push(field); rows.push(row); }
  // убираем хвостовые полностью пустые строки
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const PLAIN_NUMBER_RE = /^-?\d+(?:[.,]\d+)?$/;

/** Нейтрализовать CSV/Excel formula injection (числа со знаком «-» не трогаем). */
function neutralizeCsvFormula(v: string): string {
  if (!v || !FORMULA_PREFIX_RE.test(v) || PLAIN_NUMBER_RE.test(v)) return v;
  return `'${v}`;
}

/** Экранировать одно поле CSV (нейтрализация формул + кавычки для спецсимволов). */
function csvField(v: string, delimiter: string): string {
  const safe = neutralizeCsvFormula(v);
  return safe.includes(delimiter) || /["\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
/** Сериализовать матрицу в CSV (CRLF между строками). */
export function toCsv(rows: string[][], delimiter: ',' | ';' = ','): string {
  return rows.map((r) => r.map((c) => csvField(c ?? '', delimiter)).join(delimiter)).join('\r\n');
}

// ─── Экспорт ─────────────────────────────────────────────────────────────────

/**
 * Потолок выгрузки. Умолчание намеренно равно потолку: молча отдать первую
 * тысячу строк вместо всех — хуже, чем отдать медленно, потому что человек
 * этого не заметит и решит, что записей столько и есть. Кому нужна короткая
 * выборка, тот передаёт limit.
 */
export const EXPORT_MAX_LIMIT = 10000;
export const EXPORT_DEFAULT_LIMIT = EXPORT_MAX_LIMIT;

/**
 * Выгрузка записей в CSV.
 *
 * Лимит обязателен по существу: без него выгрузка тянула весь тип целиком —
 * 3,8 МБ и шесть секунд на «задачах». Фильтр — тот же, по которому построен
 * список; ids — строки, которые человек видит на экране после отбора в
 * браузере («Активные», исполнитель, тег…), в том же порядке: иначе на экране
 * 114 сделок, а в файле 117 (жучок №160). Права — те же, что у списка: ids
 * только сужают видимое, чужого не добавляют.
 *
 * Файл — для человека и Excel (record-csv.ts): заголовки — названия полей,
 * статус — названием, исполнители — как в карточке (из Planfix — с пометкой),
 * даты — в поясе пользователя, разделитель «;». Импорт читает его обратно.
 */
export async function exportRecordsCsv(
  objectTypeKey: string,
  viewer: Viewer,
  opts: TaskViewOptions & { limit?: number; filter?: FilterGroup; ids?: number[] } = {}
): Promise<{ csv: string; rows: number; truncated: boolean }> {
  const ot = await getObjectTypeByKey(objectTypeKey);
  if (!ot) throw Object.assign(new Error('Тип объекта не найден'), { status: 404 });
  // Скрытое от роли поле не попадает в файл даже пустой колонкой: заголовок
  // называл бы поле, которого человек в карточке не видит (жучок №237).
  const fields = withoutHiddenFields(withoutRetiredFields(ot), await hiddenFieldKeys(ot.id, viewer.role)).fields as FieldRow[];
  const capped = Math.min(
    Math.max(Math.trunc(opts.limit ?? EXPORT_DEFAULT_LIMIT) || EXPORT_DEFAULT_LIMIT, 1),
    EXPORT_MAX_LIMIT
  );
  const tz = await userTimezone(viewer.userId);

  const records = opts.filter
    ? (await searchRecordsByFilter(viewer, {
        objectTypeKey, filter: opts.filter, page: 1, limit: opts.ids ? EXPORT_MAX_LIMIT : capped, maxLimit: EXPORT_MAX_LIMIT,
        taskScope: opts.taskScope, taskUserId: opts.taskUserId,
      }))
    : null;
  const fetched = records
    ? records.data as Array<Record<string, unknown>>
    : (await listRecords(objectTypeKey, viewer, { limit: opts.ids ? EXPORT_MAX_LIMIT : capped, taskScope: opts.taskScope, taskUserId: opts.taskUserId })) as Array<Record<string, unknown>>;
  const list = opts.ids ? pickInOrder(fetched, opts.ids) : fetched;

  const header = [
    localizedBuiltinColumn('id'), localizedBuiltinColumn('title'), localizedBuiltinColumn('status'), localizedBuiltinColumn('counterparty'),
    localizedBuiltinColumn('project'), localizedBuiltinColumn('assignees'),
    ...fields.map((f) => f.name || f.key), localizedBuiltinColumn('createdAt'), localizedBuiltinColumn('dueAt'),
  ];
  const rows: string[][] = [header];
  for (const r of list) {
    const data = (r.data ?? {}) as Record<string, unknown>;
    const assignees = (Array.isArray(r.assignees) ? r.assignees as Array<{ name?: string | null; role?: string | null }> : [])
      .filter((a) => !a.role || a.role === 'assignee')
      .map((a) => (a.name ?? '').trim())
      .filter(Boolean)
      .join(', ');
    rows.push([
      String(r.id ?? ''),
      String(r.title ?? ''),
      String(r.statusName ?? r.statusKey ?? ''),
      String(r.counterpartyName ?? ''),
      String(r.projectName ?? ''),
      assignees,
      ...fields.map((f) => fieldCell(f, data[f.key], tz)),
      csvDateTime(r.createdAt, tz),
      csvDateTime(r.dueAt, tz),
    ]);
  }
  /*
   * Признак обрезки. По фильтру total известен точно — сравниваем с ним.
   * Полная выгрузка типа идёт через listRecords без count, там остаётся
   * приближение «строк не меньше потолка». По ids — нашлись не все строки
   * экрана (удалены или за потолком).
   */
  const truncated = opts.ids
    ? list.length < opts.ids.length
    // total здесь всегда посчитан (withTotal не передаём), ?? — только для типа.
    : records ? (records.meta.total ?? 0) > list.length : list.length >= capped;
  return { csv: toCsv(rows, CSV_DELIMITER), rows: list.length, truncated };
}

/** Строки с этими id в порядке ids — как на экране. */
function pickInOrder(rows: Array<Record<string, unknown>>, ids: number[]): Array<Record<string, unknown>> {
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  return ids.map((id) => byId.get(id)).filter((r): r is Record<string, unknown> => r != null);
}

// ─── Импорт ──────────────────────────────────────────────────────────────────

export interface ImportRowResult { row: number; ok: boolean; id?: number; error?: string; }
export interface ImportResult {
  total: number;
  created: number;
  failed: number;
  columns: { title: boolean; status: boolean; fields: string[]; ignored: string[] };
  results: ImportRowResult[];
  dryRun: boolean;
}

/**
 * Импорт записей из CSV. Первая строка — заголовок: колонка «Название» (или
 * title) обязательна, «Статус» — название или ключ статуса, прочие колонки
 * сопоставляются полям типа по названию или ключу (остальные игнорируются).
 * Файл из «Экспорт CSV» читается как есть: разделитель «;», дробь через
 * запятую, даты «ДД.ММ.ГГГГ» (record-csv.ts). dryRun — только проверить.
 */
export async function importRecordsCsv(
  objectTypeKey: string, csvText: string, actorId: number | null, dryRun: boolean
): Promise<ImportResult> {
  const ot = await getObjectTypeByKey(objectTypeKey);
  if (!ot) throw Object.assign(new Error('Тип объекта не найден'), { status: 404 });
  const fields = withoutRetiredFields(ot).fields as FieldRow[];
  const fieldByKey = new Map(fields.map((f) => [f.key, f]));
  const tz = actorId != null ? await userTimezone(actorId) : await accountTimezone();

  const matrix = parseCsv(csvText.replace(/^\uFEFF/, ''));
  const header = (matrix[0] ?? []).map((h) => h.trim());
  if (!header.length) throw Object.assign(new Error('Пустой CSV'), { status: 400 });
  const dataRows = matrix.slice(1);

  let titleIdx = -1;
  const statusIdx: number[] = [];
  const fieldCols: { idx: number; field: FieldRow }[] = [];
  const ignored: string[] = [];
  header.forEach((h, idx) => {
    const target = columnTarget(h, fields);
    if (target?.kind === 'field') fieldCols.push({ idx, field: fieldByKey.get(target.key)! });
    else if (target?.key === 'title') { if (titleIdx === -1) titleIdx = idx; }
    else if (target?.key === 'status') statusIdx.push(idx);
    // №, «Создана» и «Срок» выгрузки — служебные, их не импортируем молча;
    // клиента, проект и исполнителей импорт не ставит — честно говорим, что пропустил.
    else if ((!target || ['counterparty', 'project', 'assignees'].includes(target.key)) && h) ignored.push(h);
  });
  if (titleIdx === -1) throw Object.assign(new Error('В CSV нет обязательной колонки «Название» (title)'), { status: 400 });
  // Статус в файле — название («Новая») или ключ (new): ищем и так, и так.
  const statusKeyOf = (raw: string): string | null => {
    const v = raw.trim();
    if (!v) return null;
    const hit = ot.statuses.find((st) => st.key === v) ?? ot.statuses.find((st) => st.name.trim().toLowerCase() === v.toLowerCase());
    return hit?.key ?? v;
  };

  const results: ImportRowResult[] = [];
  let created = 0;
  for (let i = 0; i < dataRows.length; i++) {
    const cells = dataRows[i] ?? [];
    const rowNum = i + 2; // 1-based + заголовок
    try {
      const title = (cells[titleIdx] ?? '').trim();
      if (!title) throw Object.assign(new Error('Пустое название'), { status: 400 });
      const data: Record<string, unknown> = {};
      for (const { idx, field } of fieldCols) {
        const val = parseFieldCell(field, cells[idx] ?? '', tz);
        if (val !== null) data[field.key] = val;
      }
      const statusKey = statusIdx.map((idx) => statusKeyOf(cells[idx] ?? '')).find((key): key is string => !!key) ?? '';
      const input = { objectTypeKey, title, data, assigneeIds: [], ...(statusKey ? { statusKey } : {}) };
      // «Проверить» прогоняет те же проверки, что и создание (GitLab #97): было —
      // только название, и строка с суммой «abc» считалась годной до импорта.
      if (dryRun) {
        await checkRecordCreate(input, actorId);
        results.push({ row: rowNum, ok: true });
        created += 1;
        continue;
      }
      const rec = await createRecord(input, actorId);
      results.push({ row: rowNum, ok: true, id: rec.id as number });
      created += 1;
    } catch (e) {
      const st = (e as { status?: number })?.status;
      const msg = e instanceof Error && typeof st === 'number' && st < 500 ? t(e.message) : t('Ошибка строки');
      results.push({ row: rowNum, ok: false, error: msg });
    }
  }

  return {
    total: dataRows.length,
    created,
    failed: results.filter((r) => !r.ok).length,
    columns: { title: true, status: statusIdx.length > 0, fields: fieldCols.map((c) => c.field.key), ignored },
    results,
    dryRun,
  };
}
