// Даты записи — человеку и модели в его поясе, а не в UTC.
//
// Было (жучок №204, GitLab #48): my_tasks и поиск отдавали модели срок ISO в
// UTC. Срок «10.09.2026 весь день» в Якутске хранится как 10.09 23:59 +09 =
// «2026-09-10T14:59:00Z», а срок 10.09 03:00 — как «2026-09-09T18:00:00Z», и
// ассистент, читая дату из строки, называл «09.09.2026», хотя в «Задачах» у
// тех же задач стояло 10.09. Пояс в подсказке модель не применяет к ISO сама —
// поэтому рядом с ISO кладём то же время, уже переведённое: dueAt → dueAtLocal.

import { isValidTimezone, zonedParts } from '@avateam/shared';

/** Поля сроков и начала, которые человек называет датой. Служебные метки времени не трогаем — не раздуваем ответ. */
export const LOCAL_DATE_KEYS: readonly string[] = ['dueAt', 'startAt', 'endAt', 'reminderAt', 'slaDeadlineAt'];

/** Все метки времени записи, которые модель может прочитать и назвать человеку. */
const MODEL_DATE_KEYS: readonly string[] = [...LOCAL_DATE_KEYS, 'createdAt', 'updatedAt'];
const LOCAL_DATE_KEY_SET: ReadonlySet<string> = new Set(LOCAL_DATE_KEYS);
const RU_DATE_RE = /^\d{2}\.\d{2}\.\d{4}\b/;

/** Суффикс поля с местным временем: dueAt → dueAtLocal. */
export const LOCAL_SUFFIX = 'Local';

/** Глубина обхода: запись, её подзадачи/список — дальше лента, там сроков нет. */
const MAX_DEPTH = 4;

const pad = (n: number): string => String(n).padStart(2, '0');

/** «10.09.2026 23:59» в поясе; null — не дата или пояс неизвестен. */
export function formatLocalDateTime(value: unknown, timeZone: string): string | null {
  if (!(value instanceof Date) && typeof value !== 'string') return null;
  if (typeof value === 'string' && RU_DATE_RE.test(value.trim())) return null;
  const at = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(at.getTime()) || !isValidTimezone(timeZone)) return null;
  const p = zonedParts(at, timeZone);
  return `${pad(p.day)}.${pad(p.month)}.${p.year} ${pad(p.hour)}:${pad(p.minute)}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

/**
 * Копия значения, где рядом с каждым сроком (LOCAL_DATE_KEYS) лежит он же в
 * поясе: { dueAt: '2026-09-10T14:59:00Z' } → + dueAtLocal: '10.09.2026 23:59'.
 * Исходное не меняется; уже посчитанное «…Local» не перезаписывается.
 */
export function withLocalDates<T>(value: T, timeZone: string, depth = 0): T {
  if (depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item) => withLocalDates(item, timeZone, depth + 1)) as T;
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = isPlainObject(item) || Array.isArray(item) ? withLocalDates(item, timeZone, depth + 1) : item;
  }
  for (const key of LOCAL_DATE_KEYS) {
    const localKey = `${key}${LOCAL_SUFFIX}`;
    if (!(key in value) || localKey in value) continue;
    const local = formatLocalDateTime(value[key], timeZone);
    if (local) out[localKey] = local;
  }
  return out as T;
}

/**
 * Копия результата инструмента ДЛЯ МОДЕЛИ (GitLab #48): заменяет UTC-ISO в
 * полях дат (dueAt, startAt, endAt, reminderAt, slaDeadlineAt, createdAt,
 * updatedAt) на местное время «10.09.2026 03:00» и дублирует …Local в нужном
 * поясе. Пока рядом с dueAtLocal оставался сырой UTC dueAt «2026-09-09T18:00Z»,
 * модель всё равно пересказывала дату из него («09.09.2026»).
 */
export function localizeDatesForModel<T>(value: T, timeZone: string, depth = 0): T {
  if (depth > MAX_DEPTH || !isValidTimezone(timeZone)) return value;
  if (Array.isArray(value)) return value.map((item) => localizeDatesForModel(item, timeZone, depth + 1)) as T;
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = isPlainObject(item) || Array.isArray(item)
      ? localizeDatesForModel(item, timeZone, depth + 1)
      : item;
  }
  for (const key of MODEL_DATE_KEYS) {
    if (!(key in value)) continue;
    const local = formatLocalDateTime(value[key], timeZone);
    if (!local) continue;
    out[key] = local;
    if (LOCAL_DATE_KEY_SET.has(key)) out[`${key}${LOCAL_SUFFIX}`] = local;
  }
  return out as T;
}
