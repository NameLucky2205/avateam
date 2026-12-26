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
import { decimalOrNull, i18n, t, zonedParts, zonedTimeToInstant } from '@avateam/shared';
import type { FieldRow } from './metamodel.js';

/** Разделитель выгрузки: по нему делит колонки русский Excel. */
export const CSV_DELIMITER = ';';

/** Служебные колонки: ключ (как в старом файле) → заголовок для человека. */
export const BUILTIN_COLUMNS = {
  id: i18n('№'), title: i18n('Название'), status: i18n('Статус'),
  counterparty: i18n('Контрагент'), project: i18n('Проект'),
  assignees: i18n('Исполнители'), createdAt: i18n('Создана'), dueAt: i18n('Срок'),
} as const;

/** Локализованный заголовок служебной колонки CSV для текущей локали запроса. */
export function localizedBuiltinColumn(key: keyof typeof BUILTIN_COLUMNS): string {
  return t(BUILTIN_COLUMNS[key]);
}

const pad = (n: number): string => String(n).padStart(2, '0');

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
 * через запятую, «да/нет», даты «ДД.ММ.ГГГГ [ЧЧ:ММ]» (время — в поясе
 * пользователя), список через запятую. null — пусто.
 */
export function parseFieldCell(field: Pick<FieldRow, 'type'>, raw: string, tz: string): unknown {
  const v = raw.trim();
  if (v === '') return null;
  // Числа — по общему правилу (decimal.ts): «1 234,50» — 1 234,5, а «1e3» —
  // не число, как и в форме (GitLab #98). Неразобранное отдаём строкой как есть:
  // проверка полей откажет с понятным текстом и номером строки.
  if (field.type === 'number' || field.type === 'money') return decimalOrNull(v) ?? v;
  if (field.type === 'checkbox' || field.type === 'boolean') return /^(1|true|да|yes)$/i.test(v);
  const dm = /^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(v);
  if (dm && field.type === 'date') return `${dm[3]}-${dm[2]}-${dm[1]}`;
  if (dm && field.type === 'datetime') {
    return zonedTimeToInstant(tz, Number(dm[3]), Number(dm[2]), Number(dm[1]), Number(dm[4] ?? 0), Number(dm[5] ?? 0)).toISOString();
  }
  if (field.type === 'multilist') return v.split(/\s*[,;]\s*/).filter(Boolean);
  return v;
}

/**
 * Колонка файла → что в неё положено: служебная колонка или поле типа. Узнаём
 * и заголовок для человека («Название», «Сумма сделки» или его EN-перевод), и
 * ключ из старых выгрузок (title, amount). null — колонка не наша.
 */
export function columnTarget(header: string, fields: readonly Pick<FieldRow, 'key' | 'name'>[]):
  { kind: 'builtin'; key: keyof typeof BUILTIN_COLUMNS } | { kind: 'field'; key: string } | null {
  const h = header.trim();
  const lower = h.toLowerCase();
  for (const [key, label] of Object.entries(BUILTIN_COLUMNS) as Array<[keyof typeof BUILTIN_COLUMNS, string]>) {
    if (
      h === key ||
      lower === label.toLowerCase() ||
      lower === t(label).toLowerCase() ||
      lower === t(label, undefined, 'en').toLowerCase()
    ) {
      return { kind: 'builtin', key };
    }
  }
  if (h === 'statusName') return { kind: 'builtin', key: 'status' };
  const byKey = fields.find((f) => f.key === h);
  if (byKey) return { kind: 'field', key: byKey.key };
  const byName = fields.find((f) => f.name.trim().toLowerCase() === lower);
  return byName ? { kind: 'field', key: byName.key } : null;
}
