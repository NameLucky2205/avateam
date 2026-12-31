/**
 * Ячейки выгрузки записей в CSV — для человека и Excel, и обратно при импорте
 * (жучок №160).
 *
 * Было: заголовки техническими ключами (id, title, status=lost, closed_result,
 * dueAt), даты в UTC ISO («2026-01-20T00:00:00.000Z»), разделитель — запятая,
 * которую русский Excel не делит на колонки. Стало: заголовки — названия
 * полей, даты — в поясе пользователя «ДД.ММ.ГГГГ ЧЧ:ММ», разделитель «;»,
 * дробь через запятую. Импорт понимает и такой файл, и прежний с ключами.
 */
import { decimalOrNull, i18n, isCompositeFieldType, t, zonedParts, zonedTimeToInstant } from '@avateam/shared';
import type { FieldRow } from './metamodel.js';

/** Разделитель выгрузки: по нему делит колонки русский Excel. */
export const CSV_DELIMITER = ';';

/** Служебные колонки: ключ (как в старом файле) → заголовок для человека. */
export const BUILTIN_COLUMNS = {
  id: i18n('№'), title: i18n('Название'), status: i18n('Статус'),
  counterparty: i18n('Контрагент'), project: i18n('Проект'),
  assignees: i18n('Исполнители'), createdAt: i18n('Создана'),
  startAt: i18n('Начало'), dueAt: i18n('Срок'),
} as const;

export type BuiltinColumnKey = keyof typeof BUILTIN_COLUMNS;
export type ColumnTarget =
  | { kind: 'builtin'; key: BuiltinColumnKey }
  | { kind: 'field'; key: string };

/** Локализованный заголовок служебной колонки CSV для текущей локали запроса. */
export function localizedBuiltinColumn(key: BuiltinColumnKey): string {
  return t(BUILTIN_COLUMNS[key]);
}

const pad = (n: number): string => String(n).padStart(2, '0');

const DEFENSIVE_CSV_APOSTROPHE_RE = /^'(?=(?:[\t\r\n]|[\s\u00a0]*[=+\-@]))/;
const TRUE_BOOL_RE = /^(1|true|да|yes|истина)$/i;
const FALSE_BOOL_RE = /^(0|false|нет|no|ложь)$/i;
const RU_DATE_TIME_RE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))?$/i;
const LINK_FIELD_TYPES = new Set(['directory', 'contact', 'employee', 'task', 'project']);
const OBJECT_FIELD_TYPES = new Set(['period', 'file', 'location']);
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BRACKETED_FIELD_KEY_RE = /\s+\[([^[\]]+)\]$/;

/**
 * Снять один защитный ведущий апостроф, которым экспорт нейтрализует формулы
 * Excel (=, +, -, @, \t, \r, \n и ведущие пробелы перед формулой), не затрагивая
 * обычный текст в кавычках (#534).
 */
export function stripCsvFormulaGuard(raw: string): string {
  return DEFENSIVE_CSV_APOSTROPHE_RE.test(raw) ? raw.slice(1) : raw;
}

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function isRealClockTime(hour: number, minute: number, second = 0): boolean {
  return (
    Number.isInteger(hour) && hour >= 0 && hour <= 23 &&
    Number.isInteger(minute) && minute >= 0 && minute <= 59 &&
    Number.isInteger(second) && second >= 0 && second <= 59
  );
}

/** Строгий разбор календарной даты из ячейки CSV без переноса переполнения (31.02 → null, #536). */
export function parseCsvDate(raw: string): string | null {
  const v = stripCsvFormulaGuard(raw).trim();
  if (!v) return null;
  const ru = RU_DATE_TIME_RE.exec(v);
  if (ru) {
    const day = Number(ru[1]), month = Number(ru[2]), year = Number(ru[3]);
    if (!isRealCalendarDate(year, month, day)) return null;
    if (ru[4] !== undefined && !isRealClockTime(Number(ru[4]), Number(ru[5]), Number(ru[6] ?? 0))) return null;
    return `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;
  }
  const isoDate = ISO_DATE_RE.exec(v);
  if (isoDate) {
    const year = Number(isoDate[1]), month = Number(isoDate[2]), day = Number(isoDate[3]);
    return isRealCalendarDate(year, month, day) ? `${isoDate[1]}-${isoDate[2]}-${isoDate[3]}` : null;
  }
  const isoDt = ISO_DATE_TIME_RE.exec(v);
  if (isoDt) {
    const year = Number(isoDt[1]), month = Number(isoDt[2]), day = Number(isoDt[3]);
    const hour = Number(isoDt[4]), minute = Number(isoDt[5]), second = Number(isoDt[6] ?? 0);
    if (!isRealCalendarDate(year, month, day) || !isRealClockTime(hour, minute, second)) return null;
    if (isoDt[9] !== undefined && !isRealClockTime(Number(isoDt[10]), Number(isoDt[11]))) return null;
    return `${isoDt[1]}-${isoDt[2]}-${isoDt[3]}`;
  }
  return null;
}

/** Строгий разбор даты/времени из ячейки CSV в ISO UTC без переноса переполнения (#536). */
export function parseCsvDateTime(raw: string, tz: string): string | null {
  const v = stripCsvFormulaGuard(raw).trim();
  if (!v) return null;
  const ru = RU_DATE_TIME_RE.exec(v);
  if (ru) {
    const day = Number(ru[1]), month = Number(ru[2]), year = Number(ru[3]);
    const hour = Number(ru[4] ?? 0), minute = Number(ru[5] ?? 0), second = Number(ru[6] ?? 0);
    if (!isRealCalendarDate(year, month, day) || !isRealClockTime(hour, minute, second)) return null;
    return zonedTimeToInstant(tz, year, month, day, hour, minute, second).toISOString();
  }
  const isoDate = ISO_DATE_RE.exec(v);
  if (isoDate) {
    const year = Number(isoDate[1]), month = Number(isoDate[2]), day = Number(isoDate[3]);
    if (!isRealCalendarDate(year, month, day)) return null;
    return zonedTimeToInstant(tz, year, month, day, 0, 0, 0).toISOString();
  }
  const isoDt = ISO_DATE_TIME_RE.exec(v);
  if (isoDt) {
    const year = Number(isoDt[1]), month = Number(isoDt[2]), day = Number(isoDt[3]);
    const hour = Number(isoDt[4]), minute = Number(isoDt[5]), second = Number(isoDt[6] ?? 0);
    if (!isRealCalendarDate(year, month, day) || !isRealClockTime(hour, minute, second)) return null;
    if (isoDt[8] || isoDt[9]) {
      if (isoDt[9] && !isRealClockTime(Number(isoDt[10]), Number(isoDt[11]))) return null;
      const frac = isoDt[7] ? `.${isoDt[7]}` : '';
      const tzPart = isoDt[9] ? `${isoDt[9]}${isoDt[10]}:${isoDt[11]}` : 'Z';
      const parsed = new Date(`${isoDt[1]}-${isoDt[2]}-${isoDt[3]}T${isoDt[4]}:${isoDt[5]}:${isoDt[6] ?? '00'}${frac}${tzPart}`);
      return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
    }
    const ms = isoDt[7] ? Number(isoDt[7].padEnd(3, '0')) : 0;
    const instant = zonedTimeToInstant(tz, year, month, day, hour, minute, second);
    return new Date(instant.getTime() + ms).toISOString();
  }
  return null;
}

/**
 * Разбор системной даты записи (dueAt / startAt): дата без времени остаётся
 * YYYY-MM-DD, чтобы withZonedDates поставил конец дня для срока и начало дня
 * для старта; дата со временем переводится в ISO UTC в поясе пользователя (#537).
 */
export function parseCsvRecordTimestamp(raw: string, tz: string): string | null {
  const v = stripCsvFormulaGuard(raw).trim();
  if (!v) return null;
  const ru = RU_DATE_TIME_RE.exec(v);
  if (ru && ru[4] === undefined) {
    const day = Number(ru[1]), month = Number(ru[2]), year = Number(ru[3]);
    return isRealCalendarDate(year, month, day) ? `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}` : null;
  }
  if (ISO_DATE_RE.test(v)) return parseCsvDate(v);
  return parseCsvDateTime(v, tz);
}

function parsePositiveIntId(v: string): number | null {
  if (!/^[1-9]\d{0,15}$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function hasForbiddenJsonKey(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (depth > 20) return true;
  if (Array.isArray(value)) return value.some((item) => hasForbiddenJsonKey(item, depth + 1));
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) return true;
    if (hasForbiddenJsonKey((value as Record<string, unknown>)[key], depth + 1)) return true;
  }
  return false;
}

function parseJsonPlainObject(v: string): Record<string, unknown> | null {
  if (!v.startsWith('{') || !v.endsWith('}')) return null;
  try {
    const parsed: unknown = JSON.parse(v);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (hasForbiddenJsonKey(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Момент времени в поясе пользователя: «20.01.2026 09:00». Не дата — пусто. */
export function csvDateTime(value: unknown, tz: string): string {
  if (value == null || value === '') return '';
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  const p = zonedParts(date, tz);
  return `${pad(p.day)}.${pad(p.month)}.${p.year} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** Календарная дата «2026-01-20» → «20.01.2026»; прочее — как есть. */
export function csvDate(value: unknown): string {
  if (value == null || value === '') return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(value);
}

/** Значение поля записи — ячейкой для человека. */
export function fieldCell(field: Pick<FieldRow, 'type'>, value: unknown, tz: string): string {
  if (value == null || value === '') return '';
  switch (field.type) {
    case 'number':
    case 'money':
      return typeof value === 'number' ? String(value).replace('.', ',') : String(value);
    case 'checkbox':
      return value === true ? t('да') : value === false ? t('нет') : String(value);
    case 'date':
      return csvDate(value);
    case 'datetime':
      return csvDateTime(value, tz);
    default:
      if (Array.isArray(value) && value.every((item) => typeof item === 'string' || typeof item === 'number')) return value.join(', ');
      if (value instanceof Date) return csvDateTime(value, tz);
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}

/**
 * Ячейка из файла → значение поля. Понимает то, что отдаёт выгрузка: дробь
 * через запятую, «да/нет» и «ИСТИНА/ЛОЖЬ», даты «ДД.ММ.ГГГГ [ЧЧ:ММ]» (время —
 * в поясе пользователя, без переноса несуществующих дат), список через запятую,
 * числовые id ссылок и JSON составных/объектных полей. null — пусто.
 */
export function parseFieldCell(field: Pick<FieldRow, 'type'>, raw: string, tz: string): unknown {
  const v = stripCsvFormulaGuard(raw).trim();
  if (v === '') return null;
  // Числа — по общему правилу (decimal.ts): «1 234,50» — 1 234,5, а «1e3» —
  // не число, как и в форме (GitLab #98). Неразобранное отдаём строкой как есть:
  // проверка полей откажет с понятным текстом и номером строки.
  if (field.type === 'number' || field.type === 'money') return decimalOrNull(v) ?? v;
  if (field.type === 'checkbox' || field.type === 'boolean') {
    if (TRUE_BOOL_RE.test(v)) return true;
    if (FALSE_BOOL_RE.test(v)) return false;
    return v;
  }
  if (field.type === 'date') return parseCsvDate(v) ?? v;
  if (field.type === 'datetime') return parseCsvDateTime(v, tz) ?? v;
  if (field.type === 'multilist') return v.split(/\s*[,;]\s*/).filter(Boolean);
  if (LINK_FIELD_TYPES.has(field.type)) return parsePositiveIntId(v) ?? v;
  if (OBJECT_FIELD_TYPES.has(field.type) || isCompositeFieldType(field.type)) {
    return parseJsonPlainObject(v) ?? v;
  }
  return v;
}

function matchBuiltinLabel(lower: string): BuiltinColumnKey | null {
  for (const [key, label] of Object.entries(BUILTIN_COLUMNS) as Array<[BuiltinColumnKey, string]>) {
    if (
      lower === label.toLowerCase() ||
      lower === t(label).toLowerCase() ||
      lower === t(label, undefined, 'en').toLowerCase()
    ) {
      return key;
    }
  }
  return null;
}

function matchBuiltinKey(h: string): BuiltinColumnKey | null {
  if (h === 'statusName') return 'status';
  return Object.hasOwn(BUILTIN_COLUMNS, h) ? (h as BuiltinColumnKey) : null;
}

/**
 * Заголовок пользовательского поля в выгрузке: если его название совпадает с
 * системной колонкой или другим полем типа, дописываем ключ в квадратных
 * скобках («Срок [term]»), чтобы обратный импорт не перепутал колонки (#538).
 */
export function fieldExportHeader(
  field: Pick<FieldRow, 'key' | 'name'>,
  allFields: readonly Pick<FieldRow, 'key' | 'name'>[],
): string {
  const label = (field.name || field.key).trim();
  const lower = label.toLowerCase();
  const collidesBuiltin = matchBuiltinLabel(lower) !== null || matchBuiltinKey(label) !== null;
  const collidesSibling = allFields.some(
    (other) => other.key !== field.key && (other.name || other.key).trim().toLowerCase() === lower
  );
  return collidesBuiltin || collidesSibling ? `${label} [${field.key}]` : label;
}

/**
 * Колонка файла → что в неё положено: служебная колонка или поле типа. Узнаём
 * и заголовок для человека («Название», «Сумма сделки» или его EN-перевод), и
 * ключ из старых выгрузок (title, amount). Если название пользовательского поля
 * совпадает с системным ярлыком («Срок», «Статус»), приоритет у поля типа (#538).
 */
export function columnTarget(
  header: string,
  fields: readonly Pick<FieldRow, 'key' | 'name'>[],
): ColumnTarget | null {
  const h = stripCsvFormulaGuard(header).trim();
  if (!h) return null;
  const lower = h.toLowerCase();

  const bracketed = BRACKETED_FIELD_KEY_RE.exec(h);
  if (bracketed) {
    const byBracketKey = fields.find((f) => f.key === bracketed[1]);
    if (byBracketKey) return { kind: 'field', key: byBracketKey.key };
  }

  if (h === 'title' || matchBuiltinLabel(lower) === 'title') {
    return { kind: 'builtin', key: 'title' };
  }
  if (h === 'statusName') return { kind: 'builtin', key: 'status' };

  const byKey = fields.find((f) => f.key === h);
  if (byKey) return { kind: 'field', key: byKey.key };

  const builtinByKey = matchBuiltinKey(h);
  if (builtinByKey) return { kind: 'builtin', key: builtinByKey };

  const byName = fields.find((f) => f.name.trim().toLowerCase() === lower);
  if (byName) return { kind: 'field', key: byName.key };

  const builtinByLabel = matchBuiltinLabel(lower);
  return builtinByLabel ? { kind: 'builtin', key: builtinByLabel } : null;
}

/**
 * Сопоставить все колонки заголовка CSV в два прохода: сначала явные ключи,
 * дисамбигуированные заголовки «Поле [key]» и однозначные названия, затем
 * конфликтующие ярлыки («Срок», «Статус»). Если пользовательское поле уже
 * представлено отдельной колонкой (как в файле из «Экспорт CSV»), оставшаяся
 * колонка идёт в системную; иначе — в пользовательское поле (#538).
 */
export function resolveCsvColumns(
  headers: readonly string[],
  fields: readonly Pick<FieldRow, 'key' | 'name'>[],
): Array<ColumnTarget | null> {
  const targets: Array<ColumnTarget | null> = new Array(headers.length).fill(null);
  const claimedFields = new Set<string>();
  const claimedBuiltins = new Set<BuiltinColumnKey>();
  const ambiguous: Array<{ idx: number; fieldKey: string; builtinKey: BuiltinColumnKey }> = [];

  headers.forEach((rawHeader, idx) => {
    const h = stripCsvFormulaGuard(rawHeader).trim();
    if (!h) return;
    const lower = h.toLowerCase();

    const bracketed = BRACKETED_FIELD_KEY_RE.exec(h);
    if (bracketed) {
      const byBracketKey = fields.find((f) => f.key === bracketed[1]);
      if (byBracketKey) {
        targets[idx] = { kind: 'field', key: byBracketKey.key };
        claimedFields.add(byBracketKey.key);
        return;
      }
    }

    if (h === 'title' || h === 'statusName') {
      const key: BuiltinColumnKey = h === 'title' ? 'title' : 'status';
      targets[idx] = { kind: 'builtin', key };
      claimedBuiltins.add(key);
      return;
    }

    const byKey = fields.find((f) => f.key === h);
    if (byKey) {
      targets[idx] = { kind: 'field', key: byKey.key };
      claimedFields.add(byKey.key);
      return;
    }

    const builtinByKey = matchBuiltinKey(h);
    if (builtinByKey) {
      targets[idx] = { kind: 'builtin', key: builtinByKey };
      claimedBuiltins.add(builtinByKey);
      return;
    }

    const byName = fields.find((f) => f.name.trim().toLowerCase() === lower);
    const builtinByLabel = matchBuiltinLabel(lower);
    if (byName && builtinByLabel) {
      ambiguous.push({ idx, fieldKey: byName.key, builtinKey: builtinByLabel });
      return;
    }
    if (byName) {
      targets[idx] = { kind: 'field', key: byName.key };
      claimedFields.add(byName.key);
      return;
    }
    if (builtinByLabel) {
      targets[idx] = { kind: 'builtin', key: builtinByLabel };
      claimedBuiltins.add(builtinByLabel);
    }
  });

  for (const item of ambiguous) {
    if (item.builtinKey === 'title' && !claimedBuiltins.has('title')) {
      targets[item.idx] = { kind: 'builtin', key: 'title' };
      claimedBuiltins.add('title');
    } else if (claimedFields.has(item.fieldKey)) {
      targets[item.idx] = { kind: 'builtin', key: item.builtinKey };
      claimedBuiltins.add(item.builtinKey);
    } else {
      targets[item.idx] = { kind: 'field', key: item.fieldKey };
      claimedFields.add(item.fieldKey);
    }
  }

  return targets;
}
