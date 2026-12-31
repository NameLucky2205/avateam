// Импорт/экспорт записей в CSV. Свой RFC4180-парсер/сериализатор (без внешних либ).
// Экспорт уважает RBAC (listRecords) и field-level права; импорт создаёт записи через
// createRecord (та же валидация/права/события). Значения полей коэрсятся по типу поля.

import { pool } from './db.js';
import { CAN_BE_ASSIGNEE_SQL } from './assignee-validation.js';
import { accountId, accountTimezone, getObjectTypeByKey, type FieldRow } from './metamodel.js';
import { hiddenFieldKeys, withoutHiddenFields } from './permissions.js';
import { listRecords, checkRecordCreate, createRecord, searchRecordsByFilter, type Viewer } from './records.js';
import type { FilterGroup } from './filter.js';
import type { TaskViewOptions } from './task-view-scope.js';
import { t, withoutRetiredFields } from '@avateam/shared';
import { distinctSurname } from './user-name.js';
import { userTimezone } from './user-timezone.js';
import {
  CSV_DELIMITER,
  csvDateTime,
  fieldCell,
  fieldExportHeader,
  localizedBuiltinColumn,
  parseCsvDate,
  parseCsvDateTime,
  parseCsvRecordTimestamp,
  parseFieldCell,
  resolveCsvColumns,
  stripCsvFormulaGuard,
} from './record-csv.js';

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

const FORMULA_PREFIX_RE = /^(?:[\t\r\n]|[\s\u00a0]*[=+\-@])/;
const PLAIN_NUMBER_RE = /^-?\d+(?:[.,]\d+)?$/;

/** Нейтрализовать CSV/Excel formula injection (числа со знаком «-» без ведущих пробелов не трогаем). */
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

  const includeStartAt = objectTypeKey === 'meeting';
  const header = [
    localizedBuiltinColumn('id'), localizedBuiltinColumn('title'), localizedBuiltinColumn('status'), localizedBuiltinColumn('counterparty'),
    localizedBuiltinColumn('project'), localizedBuiltinColumn('assignees'),
    ...fields.map((f) => fieldExportHeader(f, fields)),
    localizedBuiltinColumn('createdAt'),
    ...(includeStartAt ? [localizedBuiltinColumn('startAt')] : []),
    localizedBuiltinColumn('dueAt'),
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
      ...(includeStartAt ? [csvDateTime(r.startAt, tz)] : []),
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

/** Потолок числа строк данных в одном CSV-импорте. */
export const MAX_IMPORT_ROWS = 5_000;

export interface ImportRowResult { row: number; ok: boolean; id?: number; error?: string; }
export interface ImportResult {
  total: number;
  created: number;
  failed: number;
  columns: {
    title: boolean;
    status: boolean;
    assignees?: boolean;
    startAt?: boolean;
    dueAt?: boolean;
    fields: string[];
    ignored: string[];
  };
  results: ImportRowResult[];
  dryRun: boolean;
}

export interface ImportUserRow {
  id: number;
  name: string | null;
  surname: string | null;
  login: string | null;
  email: string | null;
  status: string;
  canBeAssignee: boolean;
}

function normPersonToken(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLowerCase();
}

export interface ResolveAssigneesOptions {
  /** Поиск по email — только для owner/admin среди сотрудников (member видит лишь поля GET /api/users). */
  allowEmailLookup?: boolean;
  /** Внешнему клиенту (isStaff=false) запрещён подбор сотрудников. */
  isStaff?: boolean;
}

/**
 * Разобрать колонку «Исполнители» в список id сотрудников аккаунта (#537).
 * Понимает имя/фамилию (как выгружает экспорт), обратный порядок, логин,
 * положительный id и (только для owner/admin) email; отказывает при
 * неизвестном, неактивном (blocked/disabled), служебном или неоднозначном
 * сотруднике. Внешним клиентам (isStaff=false) подбор сотрудников запрещён.
 */
export function resolveAssigneeIdsFromUsers(
  raw: string,
  users: readonly ImportUserRow[],
  opts: ResolveAssigneesOptions = {},
): number[] {
  const cleaned = stripCsvFormulaGuard(raw).trim();
  if (!cleaned) return [];
  const tokens = cleaned.split(/\s*[,;]\s*/).map((s) => s.trim()).filter(Boolean);
  if (!tokens.length) return [];

  const isStaff = opts.isStaff ?? true;
  if (!isStaff) {
    throw Object.assign(new Error(t('Назначение исполнителей доступно только сотрудникам')), { status: 403 });
  }
  const allowEmailLookup = opts.allowEmailLookup === true;
  const ids: number[] = [];

  for (const token of tokens) {
    const norm = normPersonToken(token);
    let matches: ImportUserRow[] = [];

    if (/^[1-9]\d{0,15}$/.test(token)) {
      const numId = Number(token);
      matches = users.filter((u) => u.id === numId);
    }
    if (!matches.length) {
      matches = users.filter(
        (u) =>
          (u.login && normPersonToken(u.login) === norm) ||
          (allowEmailLookup && u.email && normPersonToken(u.email) === norm)
      );
    }
    if (!matches.length) {
      matches = users.filter((u) => {
        const n = (u.name ?? '').trim();
        const s = (u.surname ?? '').trim();
        const ds = distinctSurname(n, s, u.login, allowEmailLookup ? u.email : null);
        const full = normPersonToken([n, s].filter(Boolean).join(' '));
        const fullDistinct = normPersonToken([n, ds].filter(Boolean).join(' '));
        const reversed = n && s ? normPersonToken(`${s} ${n}`) : '';
        return (full && full === norm) || (fullDistinct && fullDistinct === norm) || (reversed && reversed === norm);
      });
    }
    if (!matches.length) {
      matches = users.filter((u) => u.name && normPersonToken(u.name) === norm);
    }

    if (!matches.length) {
      throw Object.assign(new Error(t('Сотрудник не найден: {v0}', { v0: token })), { status: 400 });
    }
    const activeAssignable = matches.filter((u) => u.status === 'active' && u.canBeAssignee);
    if (activeAssignable.length === 1) {
      ids.push(activeAssignable[0]!.id);
      continue;
    }
    if (activeAssignable.length > 1) {
      throw Object.assign(
        new Error(
          allowEmailLookup
            ? t('Найдено несколько сотрудников «{v0}» — укажите логин или email', { v0: token })
            : t('Найдено несколько сотрудников «{v0}» — укажите логин или ID', { v0: token })
        ),
        { status: 400 }
      );
    }
    const rejected = matches[0]!;
    if (rejected.status !== 'active') {
      throw Object.assign(
        new Error(
          rejected.status === 'blocked'
            ? t('Сотрудник заблокирован — назначить нельзя: {v0}', { v0: token })
            : t('Сотрудник отключён — назначить нельзя: {v0}', { v0: token })
        ),
        { status: 400 }
      );
    }
    throw Object.assign(new Error(t('Служебную учётную запись нельзя назначить исполнителем')), { status: 400 });
  }

  return [...new Set(ids)];
}

/**
 * Импорт записей из CSV. Первая строка — заголовок: колонка «Название» (или
 * title) обязательна, «Статус» — название или ключ статуса, «Исполнители»,
 * «Начало» и «Срок» заполняют системные поля, прочие колонки сопоставляются
 * полям типа по названию или ключу (остальные игнорируются).
 * Файл из «Экспорт CSV» читается как есть: разделитель «;», дробь через
 * запятую, даты «ДД.ММ.ГГГГ» (record-csv.ts). dryRun — только проверить.
 */
export async function importRecordsCsv(
  objectTypeKey: string,
  csvText: string,
  actorId: number | null,
  dryRun: boolean,
  viewer?: Pick<Viewer, 'role' | 'isStaff'>,
): Promise<ImportResult> {
  const ot = await getObjectTypeByKey(objectTypeKey);
  if (!ot) throw Object.assign(new Error('Тип объекта не найден'), { status: 404 });
  const fields = withoutRetiredFields(ot).fields as FieldRow[];
  const fieldByKey = new Map(fields.map((f) => [f.key, f]));
  const tz = actorId != null ? await userTimezone(actorId) : await accountTimezone();

  const matrix = parseCsv(csvText.replace(/^\uFEFF/, ''));
  const header = (matrix[0] ?? []).map((h) => stripCsvFormulaGuard(h).trim());
  if (!header.length) throw Object.assign(new Error('Пустой CSV'), { status: 400 });
  const dataRows = matrix.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw Object.assign(
      new Error(t('В файле слишком много строк: не больше {v0}', { v0: MAX_IMPORT_ROWS })),
      { status: 400 }
    );
  }

  const isStaff = viewer ? viewer.isStaff : true;
  const allowEmailLookup = isStaff && (viewer?.role === 'owner' || viewer?.role === 'admin');

  let titleIdx = -1;
  const statusIdx: number[] = [];
  const assigneeIdx: number[] = [];
  const startAtIdx: number[] = [];
  const dueAtIdx: number[] = [];
  const fieldCols: { idx: number; field: FieldRow }[] = [];
  const ignored: string[] = [];
  const resolvedTargets = resolveCsvColumns(header, fields);
  header.forEach((h, idx) => {
    const target = resolvedTargets[idx];
    if (target?.kind === 'field') fieldCols.push({ idx, field: fieldByKey.get(target.key)! });
    else if (target?.key === 'title') { if (titleIdx === -1) titleIdx = idx; }
    else if (target?.key === 'status') statusIdx.push(idx);
    else if (target?.key === 'assignees') assigneeIdx.push(idx);
    else if (target?.key === 'startAt') startAtIdx.push(idx);
    else if (target?.key === 'dueAt') dueAtIdx.push(idx);
    // № и «Создана» выгрузки — служебные, их не импортируем молча;
    // клиента и проект импорт не ставит — честно говорим, что пропустил.
    else if ((!target || ['counterparty', 'project'].includes(target.key)) && h) ignored.push(h);
  });
  if (titleIdx === -1) throw Object.assign(new Error('В CSV нет обязательной колонки «Название» (title)'), { status: 400 });
  // Статус в файле — название («Новая») или ключ (new): ищем и так, и так.
  const statusKeyOf = (raw: string): string | null => {
    const v = stripCsvFormulaGuard(raw).trim();
    if (!v) return null;
    const hit = ot.statuses.find((st) => st.key === v) ?? ot.statuses.find((st) => st.name.trim().toLowerCase() === v.toLowerCase());
    return hit?.key ?? v;
  };

  let cachedUsers: ImportUserRow[] | null = null;
  const loadAccountUsers = async (): Promise<ImportUserRow[]> => {
    if (cachedUsers) return cachedUsers;
    const acc = await accountId();
    const emailCol = allowEmailLookup ? 'email' : 'NULL::text AS email';
    const { rows } = await pool.query<{
      id: number | string;
      name: string | null;
      surname: string | null;
      login: string | null;
      email: string | null;
      status: string;
      canBeAssignee: boolean;
    }>(
      `SELECT id, name, surname, login, ${emailCol}, status, ${CAN_BE_ASSIGNEE_SQL} AS "canBeAssignee"
         FROM users
        WHERE account_id = $1`,
      [acc]
    );
    cachedUsers = rows.map((r) => ({ ...r, id: Number(r.id), email: allowEmailLookup ? r.email : null }));
    return cachedUsers;
  };

  const results: ImportRowResult[] = [];
  let created = 0;
  for (let i = 0; i < dataRows.length; i++) {
    const cells = dataRows[i] ?? [];
    const rowNum = i + 2; // 1-based + заголовок
    try {
      const title = stripCsvFormulaGuard(cells[titleIdx] ?? '').trim();
      if (!title) throw Object.assign(new Error('Пустое название'), { status: 400 });
      const data: Record<string, unknown> = {};
      for (const { idx, field } of fieldCols) {
        const rawCell = cells[idx] ?? '';
        const cleanedCell = stripCsvFormulaGuard(rawCell).trim();
        if (cleanedCell === '') continue;
        const label = field.name || field.key;
        if (field.type === 'date') {
          const parsed = parseCsvDate(rawCell);
          if (parsed === null) throw Object.assign(new Error(t('Поле «{v0}» должно быть датой', { v0: label })), { status: 400 });
          data[field.key] = parsed;
          continue;
        }
        if (field.type === 'datetime') {
          const parsed = parseCsvDateTime(rawCell, tz);
          if (parsed === null) throw Object.assign(new Error(t('Поле «{v0}» должно быть датой', { v0: label })), { status: 400 });
          data[field.key] = parsed;
          continue;
        }
        const val = parseFieldCell(field, rawCell, tz);
        if ((field.type === 'checkbox' || field.type === 'boolean') && typeof val !== 'boolean') {
          throw Object.assign(new Error(t('Поле «{v0}» должно быть значением да/нет', { v0: label })), { status: 400 });
        }
        if (val !== null) data[field.key] = val;
      }
      const statusKey = statusIdx.map((idx) => statusKeyOf(cells[idx] ?? '')).find((key): key is string => !!key) ?? '';
      const rawAssignees = assigneeIdx
        .map((idx) => stripCsvFormulaGuard(cells[idx] ?? '').trim())
        .filter(Boolean);
      const assigneeIds = rawAssignees.length
        ? resolveAssigneeIdsFromUsers(
            rawAssignees.join(', '),
            isStaff ? await loadAccountUsers() : [],
            { allowEmailLookup, isStaff },
          )
        : [];
      const rawStartAt = startAtIdx
        .map((idx) => stripCsvFormulaGuard(cells[idx] ?? '').trim())
        .find(Boolean);
      let startAt: string | undefined;
      if (rawStartAt) {
        const parsed = parseCsvRecordTimestamp(rawStartAt, tz);
        if (!parsed) {
          throw Object.assign(new Error(t('Поле «{v0}» должно быть датой', { v0: localizedBuiltinColumn('startAt') })), { status: 400 });
        }
        startAt = parsed;
      }
      const rawDueAt = dueAtIdx
        .map((idx) => stripCsvFormulaGuard(cells[idx] ?? '').trim())
        .find(Boolean);
      let dueAt: string | undefined;
      if (rawDueAt) {
        const parsed = parseCsvRecordTimestamp(rawDueAt, tz);
        if (!parsed) {
          throw Object.assign(new Error(t('Поле «{v0}» должно быть датой', { v0: localizedBuiltinColumn('dueAt') })), { status: 400 });
        }
        dueAt = parsed;
      }
      const input = {
        objectTypeKey,
        title,
        data,
        assigneeIds,
        ...(statusKey ? { statusKey } : {}),
        ...(startAt ? { startAt } : {}),
        ...(dueAt ? { dueAt } : {}),
      };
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
    columns: {
      title: true,
      status: statusIdx.length > 0,
      ...(assigneeIdx.length > 0 ? { assignees: true } : {}),
      ...(startAtIdx.length > 0 ? { startAt: true } : {}),
      ...(dueAtIdx.length > 0 ? { dueAt: true } : {}),
      fields: fieldCols.map((c) => c.field.key),
      ignored,
    },
    results,
    dryRun,
  };
}
