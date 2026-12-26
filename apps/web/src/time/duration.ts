import { t } from '@/i18n';
// Ввод длительности одной строкой: «1:30», «1ч30м», «90», «1,5ч».
//
// Два числовых поля со стрелочками человек заполняет в четыре действия — клик,
// число, таб, число. Строка принимает то, как о времени думают вслух.
//
// Разбор обязан быть предсказуемым: непонятое отвергаем (null), а не толкуем
// наугад. Голое число — минуты, как в Jira и Toggl: только при такой трактовке
// «90» не превращается в 90 часов из-за опечатки.

/** Больше недели за один раз не тратят — это опечатка, а не работа. */
export const MAX_DURATION_MINUTES = 7 * 24 * 60;

/** Часы: ч, час, часа, часов, h, hour, hours. */
// i18n-ignore: duration parser unit regex fragment (RU + EN)
const HOURS_UNIT = '(?:ч(?:ас(?:а|ов)?)?|h(?:ours?)?)';
/** Минуты: м, мин, минут(а/ы/у), m, min, minute(s). */
// i18n-ignore: duration parser unit regex fragment (RU + EN)
const MINUTES_UNIT = '(?:м(?:ин(?:ут(?:а|ы|у)?)?)?|m(?:in(?:utes?)?)?)';
const NUMBER = '(\\d+(?:\\.\\d+)?)';

/**
 * Часы и минуты словами. Обе части необязательны, но лишнего в строке быть не
 * должно: «1ч 30 задача» — не длительность, а начало фразы.
 *
 * Единица у минут необязательна намеренно: «2ч 30» и просто «90» — привычная
 * запись, и обе означают минуты.
 */
const WORDS = new RegExp(
  `^(?:${NUMBER}\\s*${HOURS_UNIT}\\s*)?(?:${NUMBER}\\s*(${MINUTES_UNIT})?\\s*)?$`,
);

/** Часы через двоеточие: 1:30. Минут в таком виде не бывает больше 59. */
const COLON = /^(\d+):(\d{1,2})$/;

/** Строка в вид, с которым работают разборщики: без регистра и без запятой. */
function normalize(input: string): string {
  return input.trim().toLowerCase().replace(/,/g, '.');
}

/** Итог в целых минутах: сервер дробных не принимает. Ноль и перебор — не время. */
function minutesOrNull(total: number): number | null {
  if (!Number.isFinite(total)) return null;
  const rounded = Math.round(total);
  if (rounded <= 0 || rounded > MAX_DURATION_MINUTES) return null;
  return rounded;
}

/**
 * Разобрать строку в минуты. null — не поняли; вызывающая сторона показывает
 * это человеку, а не сохраняет догадку.
 */
export function parseDuration(input: string): number | null {
  const text = normalize(input);
  if (!text) return null;

  const colon = COLON.exec(text);
  if (colon) {
    const hours = Number(colon[1]);
    const minutes = Number(colon[2]);
    if (minutes > 59) return null;
    return minutesOrNull(hours * 60 + minutes);
  }

  const words = WORDS.exec(text);
  if (!words) return null;
  const [, rawHours, rawMinutes, minutesUnit] = words;
  // Ни часов, ни минут — значит, совпала пустая строка: цифр в записи не было.
  if (rawHours === undefined && rawMinutes === undefined) return null;
  // Дробь без единицы — догадка: «1.5» это полторы минуты или полтора часа?
  // Спрашивать не у кого, поэтому отвергаем, а не выбираем за человека.
  if (rawMinutes !== undefined && minutesUnit === undefined && rawMinutes.includes('.')) {
    return null;
  }

  const hours = rawHours === undefined ? 0 : Number(rawHours);
  const minutes = rawMinutes === undefined ? 0 : Number(rawMinutes);
  return minutesOrNull(hours * 60 + minutes);
}

/**
 * Минуты в человеческую запись. Нужна и итогу, и подсказке под полем ввода — по
 * ней человек сверяет, что его поняли.
 */
export function formatMinutes(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return t('0 мин');
  const whole = Math.round(minutes);
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  if (hours && rest) return t('{v0} ч {v1} мин', { v0: hours, v1: rest });
  if (hours) return t('{v0} ч', { v0: hours });
  return t('{v0} мин', { v0: rest });
}

/** Предел примечания к времени — как MAX_TIME_NOTE на сервере (time-rules.ts). */
export const TIME_NOTE_LIMIT = 500;

/** День по местному календарю браузера строкой YYYY-MM-DD — для max у поля даты. */
export function localDayIso(at: Date): string {
  const m = String(at.getMonth() + 1).padStart(2, '0');
  const d = String(at.getDate()).padStart(2, '0');
  return `${at.getFullYear()}-${m}-${d}`;
}
