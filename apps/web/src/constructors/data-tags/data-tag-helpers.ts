// Вспомогательные константы и утилиты конструктора меток данных (Data Tags).
// Держим здесь подмножество типов подполей и slug-генерацию, чтобы UI-компоненты
// оставались тонкими.
import type { DataTagField, DataTagSummaryFn } from '../../api';
import { i18n, t as tr } from '@/i18n';

export interface SubFieldTypeDef {
  key: string;
  name: string;
  /** true — значение числовое, подходит как поле для агрегаций sum/avg/min/max */
  numeric: boolean;
}

// Подмножество типов полей метамодели, разрешённое для подполей метки.
export const SUBFIELD_TYPES: readonly SubFieldTypeDef[] = [
  { key: 'string', name: i18n('Строка'), numeric: false },
  { key: 'text', name: i18n('Текст'), numeric: false },
  { key: 'number', name: i18n('Число'), numeric: true },
  { key: 'money', name: i18n('Деньги'), numeric: true },
  { key: 'date', name: i18n('Дата'), numeric: false },
  { key: 'datetime', name: i18n('Дата и время'), numeric: false },
  { key: 'list', name: i18n('Список'), numeric: false },
  { key: 'checkbox', name: i18n('Чекбокс'), numeric: false },
] as const;

export const SUMMARY_FNS: readonly { key: DataTagSummaryFn; name: string }[] = [
  { key: 'sum', name: i18n('Сумма') },
  { key: 'avg', name: i18n('Среднее') },
  { key: 'min', name: i18n('Минимум') },
  { key: 'max', name: i18n('Максимум') },
  { key: 'count', name: i18n('Количество') },
] as const;

const SUBFIELD_TYPE_BY_KEY: Record<string, SubFieldTypeDef> = Object.fromEntries(
  SUBFIELD_TYPES.map((t) => [t.key, t]),
);

export function subFieldTypeName(key: string): string {
  const raw = SUBFIELD_TYPE_BY_KEY[key]?.name;
  return raw ? tr(raw) : key;
}

export function isNumericSubField(field: DataTagField): boolean {
  return SUBFIELD_TYPE_BY_KEY[field.type]?.numeric ?? false;
}

/** Агрегации, кроме count, требуют выбранного поля. */
export function summaryFnNeedsField(fn: DataTagSummaryFn): boolean {
  return fn !== 'count';
}

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya',
};

/** Машинный ключ из произвольной строки: [a-z0-9_]. */
export function slugifyKey(input: string): string {
  return input
    .toLowerCase()
    .split('')
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

const KEY_PATTERN = /^[a-z0-9_]+$/;

export function isValidKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

export function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const TZ_SUFFIX_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

/** Значение подполя date для <input type="date"> (YYYY-MM-DD, без сдвига пояса для чистой даты). */
export function toDataTagDateInput(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw) return '';
  if (DATE_ONLY_RE.test(raw)) return raw;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad4(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Значение подполя datetime для <input type="datetime-local"> (YYYY-MM-DDTHH:mm, местное время).
 * ISO со смещением/Z приводится к локальному времени; локальный ввод сохраняется как есть;
 * устаревшая дата без времени (YYYY-MM-DD) получает 00:00 без сдвига UTC (#741).
 */
export function toDataTagDateTimeInput(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw) return '';
  if (DATE_ONLY_RE.test(raw)) return `${raw}T00:00`;
  if (LOCAL_DATETIME_RE.test(raw)) return raw.slice(0, 16);
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad4(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Нормализация значения подполя datetime перед отправкой в API:
 * - пусто → undefined;
 * - ISO с явным поясом (не тронутое значение с сервера) → сохраняется без потерь;
 * - локальное значение из <input type="datetime-local"> → ISO-строка UTC;
 * - невалидное значение (в т.ч. промежуточный год < 1900) → null.
 */
export function normalizeDataTagDateTimeValue(value: unknown): string | null | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return undefined;

  if (TZ_SUFFIX_RE.test(raw)) {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? null : raw;
  }

  const dateOnly = DATE_ONLY_RE.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (year < MIN_YEAR || year > MAX_YEAR || !isValidCalendarDate(year, month, day)) return null;
    return raw;
  }

  const local = LOCAL_DATETIME_RE.exec(raw);
  if (!local) return null;
  const year = Number(local[1]);
  const month = Number(local[2]);
  const day = Number(local[3]);
  const hours = Number(local[4]);
  const minutes = Number(local[5]);
  const seconds = local[6] ? Number(local[6]) : 0;
  if (
    year < MIN_YEAR || year > MAX_YEAR
    || !isValidCalendarDate(year, month, day)
    || hours > 23 || minutes > 59 || seconds > 59
  ) {
    return null;
  }
  const d = new Date(year, month - 1, day, hours, minutes, seconds);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const DATE_FMT: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
};

const DATETIME_FMT: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
};

/** Читаемое отображение подполя date / datetime в карточке метки данных (#741). */
export function formatDataTagDateValue(
  type: 'date' | 'datetime',
  value: unknown,
  locale: string,
): string {
  if (value == null || value === '') return '—';
  const raw = typeof value === 'string' ? value.trim() : String(value);
  if (!raw) return '—';

  const dateOnly = DATE_ONLY_RE.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isValidCalendarDate(year, month, day)) return raw;
    return `${pad2(day)}.${pad2(month)}.${year}`;
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;

  if (type === 'date') {
    if (/T00:00:00(?:\.0+)?Z$/i.test(raw)) {
      return `${pad2(parsed.getUTCDate())}.${pad2(parsed.getUTCMonth() + 1)}.${parsed.getUTCFullYear()}`;
    }
    return parsed.toLocaleDateString(locale, DATE_FMT);
  }

  return parsed.toLocaleString(locale, DATETIME_FMT);
}
