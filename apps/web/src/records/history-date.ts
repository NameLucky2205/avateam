// Даты в «Истории» карточки — по типу поля, а не по виду строки.
//
// Было (GitLab #101): «Окончание: 2026-10-10 → 31.12.2026, 21:00». Старое
// значение — день без времени — выводилось сырым, а новое карточка сохраняла
// моментом «полдень UTC», и история показывала его временем Якутска. У поля-даты
// времени нет: оба значения — днём «ДД.ММ.ГГГГ», без сдвига пояса.

import { formatDateFieldDay } from '@avateam/shared';

const PLAIN_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Текст даты для истории или null, если значение — не день (его покажут
 * как дату-время или как есть). isDateField — поле метамодели типа date/datetime.
 */
export function historyDayText(value: unknown, isDateField: boolean): string | null {
  if (typeof value !== 'string') return null;
  if (isDateField || PLAIN_DAY.test(value.trim())) return formatDateFieldDay(value);
  return null;
}

/*
 * «Старт» и «Срок» — колонки самой записи, а не поля метамодели.
 *
 * Было (GitLab #131): «Начало: 31.12.2026, 21:00 → —». Карточка ставит эти
 * даты днём и хранит их моментом «полдень UTC» (dateInputToIso), а история
 * выводила момент временем Якутска — отсюда 21:00. В dateKeys эти ключи не
 * попадают: там только поля метамодели, поэтому исправление #101 их не задело.
 *
 * Время у срока бывает настоящим — задачу можно поставить «на 15:30» из модуля
 * «Задачи». Поэтому днём показываем только моменты, которыми хранится «весь
 * день», — то же правило, что у чипа срока в списке задач: полдень UTC,
 * местная полночь или 23:59.
 */
const SYSTEM_DAY_KEYS: ReadonlySet<string> = new Set(['startAt', 'dueAt']);
const END_OF_DAY_MINUTES = 23 * 60 + 59;
const pad2 = (n: number): string => String(n).padStart(2, '0');

function isWholeDayMoment(moment: Date): boolean {
  if (moment.getUTCHours() === 12 && moment.getUTCMinutes() === 0) return true;
  const local = moment.getHours() * 60 + moment.getMinutes();
  return local === 0 || local === END_OF_DAY_MINUTES;
}

/** Текст «Старта»/«Срока» днём или null — тогда значение покажут датой и временем. */
export function systemDayText(key: string, value: unknown): string | null {
  if (!SYSTEM_DAY_KEYS.has(key) || typeof value !== 'string') return null;
  if (PLAIN_DAY.test(value.trim())) return formatDateFieldDay(value);
  const moment = new Date(value);
  if (Number.isNaN(moment.getTime()) || !isWholeDayMoment(moment)) return null;
  // Полдень UTC — один и тот же день от UTC−11 до UTC+11; местные полночь и
  // 23:59 — день по местному календарю, а не по UTC (полночь Якутска — это
  // 15:00 UTC предыдущего дня).
  if (moment.getUTCHours() === 12 && moment.getUTCMinutes() === 0) return formatDateFieldDay(value);
  return `${pad2(moment.getDate())}.${pad2(moment.getMonth() + 1)}.${moment.getFullYear()}`;
}
