import { intlLocale } from '@/i18n';
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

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

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDateCell(value: unknown, fieldType: 'date' | 'datetime'): string {
  const raw = value instanceof Date ? value.toISOString() : typeof value === 'string' ? value.trim() : '';
  if (!raw) return String(value);

  const dateOnly = DATE_ONLY_RE.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isValidCalendarDate(year, month, day)) return String(value);
    return `${pad2(day)}.${pad2(month)}.${year}`;
  }

  const iso = ISO_DATETIME_RE.exec(raw);
  if (!iso) return String(value);

  const year = Number(iso[1]);
  const month = Number(iso[2]);
  const day = Number(iso[3]);
  const hours = Number(iso[4]);
  const minutes = Number(iso[5]);
  const seconds = iso[6] ? Number(iso[6]) : 0;
  const tz = iso[7];

  if (!isValidCalendarDate(year, month, day) || hours > 23 || minutes > 59 || seconds > 59) {
    return String(value);
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return String(value);

  const isUtcMidnight = tz?.toUpperCase() === 'Z' && hours === 0 && minutes === 0 && seconds === 0;
  if (fieldType === 'date') {
    if (isUtcMidnight || !tz) return `${pad2(day)}.${pad2(month)}.${year}`;
    return parsed.toLocaleDateString(intlLocale(), DATE_FMT);
  }

  if (isUtcMidnight) return `${pad2(day)}.${pad2(month)}.${year}`;
  const isLocalMidnight =
    parsed.getHours() === 0 && parsed.getMinutes() === 0 && parsed.getSeconds() === 0;
  if (isLocalMidnight) {
    return parsed.toLocaleDateString(intlLocale(), DATE_FMT);
  }
  return parsed.toLocaleString(intlLocale(), DATETIME_FMT);
}

/**
 * Форматирует значение пользовательского поля для ячейки таблицы записей.
 * Даты и даты-время отображаются в русском формате `DD.MM.YYYY` / `DD.MM.YYYY, HH:MM`
 * (как в карточке записи), а не сырой ISO-строкой.
 */
export function formatRecordCellValue(value: unknown, fieldType?: string): string {
  if (value == null || value === '') return '';
  if (fieldType === 'date' || fieldType === 'datetime') {
    return formatDateCell(value, fieldType);
  }
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}
