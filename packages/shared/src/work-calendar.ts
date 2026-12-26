/**
 * Производственный календарь РФ для пятидневки: какие дни рабочие.
 *
 * Нужен сроку оплаты счёта («5 рабочих дней», задача #60690). До него в коде
 * рабочих дней не было вовсе: SLA обращений (sla.ts) знает дни недели и часы,
 * но не праздники.
 *
 * Годы 2024–2027 — по постановлениям Правительства о переносе выходных:
 *   2024 — от 10.08.2023 № 1306; 2025 — от 04.10.2024 № 1335;
 *   2026 — от 24.09.2025 № 1466; 2027 — от 17.09.2026 № 1187.
 * Списки — только будни, которые стали выходными, и выходные, ставшие рабочими.
 * Год вне таблицы считается по ст. 112 ТК РФ: Пн–Пт, кроме праздников, а
 * праздник в субботу или воскресенье переносится на следующий будний день
 * (кроме 1–8 января — их переносит только постановление, а его ещё нет).
 * Новый год добавляют сюда же, когда выйдет постановление.
 */

import { t } from './i18n/core.js';

/** Будни, объявленные выходными: праздники и переносы. */
const HOLIDAYS_BY_YEAR: Readonly<Record<number, readonly string[]>> = {
  2024: [
    '01-01', '01-02', '01-03', '01-04', '01-05', '01-08', '02-23', '03-08', '04-29', '04-30',
    '05-01', '05-09', '05-10', '06-12', '11-04', '12-30', '12-31',
  ],
  2025: [
    '01-01', '01-02', '01-03', '01-06', '01-07', '01-08', '05-01', '05-02', '05-08', '05-09',
    '06-12', '06-13', '11-03', '11-04', '12-31',
  ],
  2026: [
    '01-01', '01-02', '01-05', '01-06', '01-07', '01-08', '01-09', '02-23', '03-09', '05-01',
    '05-11', '06-12', '11-04', '12-31',
  ],
  2027: [
    '01-01', '01-04', '01-05', '01-06', '01-07', '01-08', '02-22', '02-23', '03-08', '05-03',
    '05-10', '06-14', '11-04', '11-05', '12-31',
  ],
};

/** Субботы, ставшие рабочими по переносу. */
const WORKING_WEEKENDS_BY_YEAR: Readonly<Record<number, readonly string[]>> = {
  2024: ['04-27', '11-02', '12-28'],
  2025: ['11-01'],
  2026: [],
  2027: ['02-20'],
};

/** Нерабочие праздничные дни по ст. 112 ТК РФ (месяц-день). */
const LABOR_CODE_HOLIDAYS = ['01-01', '01-02', '01-03', '01-04', '01-05', '01-06', '01-07', '01-08',
  '02-23', '03-08', '05-01', '05-09', '06-12', '11-04'] as const;
/** Январские праздники в выходной не переносятся на следующий будний день сами. */
const JANUARY_BLOCK_END = '01-08';

export const WORK_CALENDAR_YEARS = Object.keys(HOLIDAYS_BY_YEAR).map(Number);

const DAY_MS = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Предохранитель: столько рабочих дней подряд не бывает в сроке оплаты. */
const MAX_WORKING_DAYS = 3660;

const toUtc = (date: string): number => {
  const m = ISO_DATE.exec(date);
  if (!m) throw new Error(t('Дата ожидается как ГГГГ-ММ-ДД: {date}', { date }));
  const tMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(tMs).toISOString().slice(0, 10) !== date) throw new Error(t('Нет такой даты: {date}', { date }));
  return tMs;
};
const fromUtc = (t: number): string => new Date(t).toISOString().slice(0, 10);
const isWeekend = (t: number): boolean => { const d = new Date(t).getUTCDay(); return d === 0 || d === 6; };

const tableCache = new Map<number, { off: ReadonlySet<string>; on: ReadonlySet<string> }>();

/** Год вне таблицы: праздники ТК, выпавшие на выходной, сдвигаются на ближайший будний. */
function laborCodeYear(year: number): { off: ReadonlySet<string>; on: ReadonlySet<string> } {
  const off = new Set<string>();
  for (const md of LABOR_CODE_HOLIDAYS) {
    let t = toUtc(`${year}-${md}`);
    if (!isWeekend(t)) { off.add(fromUtc(t)); continue; }
    if (md <= JANUARY_BLOCK_END) continue;
    while (isWeekend(t) || off.has(fromUtc(t))) t += DAY_MS;
    off.add(fromUtc(t));
  }
  return { off, on: new Set() };
}

function yearTable(year: number): { off: ReadonlySet<string>; on: ReadonlySet<string> } {
  const cached = tableCache.get(year);
  if (cached) return cached;
  const listed = HOLIDAYS_BY_YEAR[year];
  const table = listed
    ? { off: new Set(listed.map(md => `${year}-${md}`)), on: new Set((WORKING_WEEKENDS_BY_YEAR[year] ?? []).map(md => `${year}-${md}`)) }
    : laborCodeYear(year);
  tableCache.set(year, table);
  return table;
}

/** Рабочий ли день t (полночь UTC) с датой date = fromUtc(t) — без повторного разбора строки. */
function workingAt(t: number, date: string): boolean {
  const table = yearTable(new Date(t).getUTCFullYear());
  if (table.on.has(date)) return true;
  return !isWeekend(t) && !table.off.has(date);
}

/** Рабочий ли день (ГГГГ-ММ-ДД) по пятидневке. */
export function isWorkingDay(date: string): boolean {
  return workingAt(toUtc(date), date);
}

/** Является ли день (ГГГГ-ММ-ДД) нерабочим праздничным/перенесённым выходным по календарю РФ. */
export function isHoliday(date: string): boolean {
  const t = toUtc(date);
  return yearTable(new Date(t).getUTCFullYear()).off.has(date);
}

/** Является ли выходной день (ГГГГ-ММ-ДД) рабочей субботой по постановлению о переносе. */
export function isTransferredWorkingDay(date: string): boolean {
  const t = toUtc(date);
  return yearTable(new Date(t).getUTCFullYear()).on.has(date);
}

/**
 * Готовые сроки: (дата, дней) → дата. Функция чистая, а счетов с одной датой и
 * одним сроком много — входной экран документооборота считал срок 4 350 счетам
 * на каждый запрос, и обход календаря занимал до 100 мс из ответа (жучок №221).
 * Предел — чтобы долгоживущий процесс не копил даты без конца.
 */
const dueCache = new Map<string, string>();
const DUE_CACHE_LIMIT = 50_000;

/**
 * Дата через days рабочих дней после date: сам date не считается, срок —
 * days-й рабочий день после него. Счёт от пятницы 16.10.2026 на 5 рабочих
 * дней — до пятницы 23.10.2026. days = 0 — тот же день.
 */
export function addWorkingDays(date: string, days: number): string {
  const key = `${date}|${days}`;
  const cached = dueCache.get(key);
  if (cached !== undefined) return cached;
  if (!Number.isInteger(days) || days < 0 || days > MAX_WORKING_DAYS) {
    throw new Error(t('Число рабочих дней вне диапазона: {days}', { days }));
  }
  let ts = toUtc(date);
  let left = days;
  while (left > 0) {
    ts += DAY_MS;
    if (workingAt(ts, fromUtc(ts))) left -= 1;
  }
  const due = fromUtc(ts);
  if (dueCache.size >= DUE_CACHE_LIMIT) dueCache.clear();
  dueCache.set(key, due);
  return due;
}

/** Рабочих дней в году — для сверки таблицы с официальным календарём. */
export function workingDaysInYear(year: number): number {
  let count = 0;
  for (let t = Date.UTC(year, 0, 1); new Date(t).getUTCFullYear() === year; t += DAY_MS) {
    if (isWorkingDay(fromUtc(t))) count += 1;
  }
  return count;
}
