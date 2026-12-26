// Значения полей-дат записи (type = date/datetime в метамодели): разбор ввода,
// хранение и пара «Начало — Окончание».
//
// Было (GitLab #100, #101, 19.10.2026): в форме создания дата была текстовым
// полем, и «20.10.2026» — так даты показаны в карточке — сервер отвергал
// «Поле «Начало» должно быть датой», а Окончание раньше Начала сохранялось
// молча. Карточка же сохраняла дату моментом «полдень UTC», и история
// показывала «2026-10-10 → 31.12.2026, 21:00». Стало: день без времени живёт
// строкой YYYY-MM-DD, ДД.ММ.ГГГГ принимается и приводится к ней, а конец
// периода не раньше его начала — одно правило для формы и для сервера.

import { getLocale, t } from './i18n/core.js';
import { formatDate } from './i18n/format.js';

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const RU_DAY = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
const ISO_MOMENT = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}/;

const pad = (n: number): string => String(n).padStart(2, '0');

/** Существует ли такой день: 31.02 и 00.13 датой не считаем. */
function realDay(y: number, m: number, d: number): boolean {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/**
 * «20.10.2026» → «2026-10-20». Остальное возвращается как есть: ISO уже
 * правильный, а мусор отвергнет проверка типа с понятным сообщением.
 */
export function normalizeDateFieldValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const m = RU_DAY.exec(value.trim());
  if (!m) return value;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return realDay(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : value;
}

/**
 * День значения поля-даты — YYYY-MM-DD — или null, если это не дата.
 *
 * Момент со временем («2026-12-31T12:00:00.000Z» — так карточка сохраняла
 * дату до #101) даёт свой день по UTC: полдень UTC выбран тогда ровно затем,
 * чтобы день был одним и тем же от UTC−11 до UTC+11.
 */
export function dateFieldDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const iso = ISO_DAY.exec(text) ?? ISO_MOMENT.exec(text);
  if (iso) {
    const [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    if (!realDay(y, m, d)) return null;
    if (iso[0].length === text.length) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const moment = new Date(text);
    return Number.isNaN(moment.getTime()) ? null : moment.toISOString().slice(0, 10);
  }
  const normalized = normalizeDateFieldValue(text);
  return typeof normalized === 'string' && ISO_DAY.test(normalized) ? normalized : null;
}

/** «2026-10-20» (или момент) → «20.10.2026» (ru) / «10/20/2026» (en); не дата — null. */
export function formatDateFieldDay(value: unknown): string | null {
  const day = dateFieldDay(value);
  if (!day) return null;
  if (getLocale() === 'en') {
    const formatted = formatDate(day, { locale: 'en' });
    return formatted === '—' ? null : formatted;
  }
  const [y, m, d] = day.split('-');
  return `${d}.${m}.${y}`;
}

/**
 * Поля-периоды: ключ начала и ключ конца. Ключи, а не тип записи: у договора и
 * у проекта поля называются одинаково (start/end), и правило должно работать
 * для любого типа, где такая пара заведена.
 */
export const DATE_RANGE_FIELDS: ReadonlyArray<readonly [start: string, end: string]> = [['start', 'end']];

interface DateFieldMeta { readonly key: string; readonly name?: string | null; readonly type: string }

export interface DateRangeProblem {
  /** Поле, у которого показать ошибку, — конец периода. */
  readonly key: string;
  readonly message: string;
}

const isDateType = (type: string | undefined): boolean => type === 'date' || type === 'datetime';

/**
 * Конец периода раньше начала — ошибка у поля конца. Пустое или нераспознанное
 * значение не сравниваем: обязательность и формат проверяются отдельно.
 */
export function dateRangeProblem(
  fields: ReadonlyArray<DateFieldMeta>, data: Readonly<Record<string, unknown>>,
): DateRangeProblem | null {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  for (const [startKey, endKey] of DATE_RANGE_FIELDS) {
    const start = byKey.get(startKey);
    const end = byKey.get(endKey);
    if (!start || !end || !isDateType(start.type) || !isDateType(end.type)) continue;
    const from = dateFieldDay(data[startKey]);
    const to = dateFieldDay(data[endKey]);
    if (from && to && to < from) {
      const endName = end.name || endKey;
      const startName = start.name || startKey;
      return {
        key: endKey,
        message: t('«{endName}» ({to}) не может быть раньше, чем «{startName}» ({from})', {
          endName,
          to: formatDateFieldDay(to),
          startName,
          from: formatDateFieldDay(from),
        }),
      };
    }
  }
  return null;
}
