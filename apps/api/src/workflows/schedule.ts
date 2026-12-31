// Разбор расписания workflow.
//
// Отдельный модуль, а не часть triggers.ts: разбор нужен и планировщику, и
// проверке при сохранении (workflows/model.ts), а triggers.ts сам берёт из
// model.ts список воркфлоу — прямая связь в обе стороны дала бы цикл.
//
// Расписание бывает двух видов, и это разные вещи:
//   • ИНТЕРВАЛ — «каждые N»: движок смотрит, прошло ли N с прошлого запуска;
//   • ВРЕМЯ СУТОК — «в 9:00», при желании по дням недели: движок смотрит, была
//     ли пройдена очередная точка расписания после прошлого запуска.
//
// Раньше принимались только формы 'every N minutes' и '5m', тогда как интерфейс
// подписывал поле «Расписание (cron)», объяснял формат cron и подставлял по
// умолчанию '*/5 * * * *'. Такая строка не разбиралась, и tickAccountSchedules
// молча пропускал воркфлоу — расписание, созданное точно по подсказке, не
// срабатывало НИ РАЗУ и ничего об этом не сообщало.
//
// Время суток считается в ЧАСОВОМ ПОЯСЕ АККАУНТА (accounts.timezone), а не по
// часам сервера: сервер живёт в UTC, и «каждый день в 9:00» у московской
// компании срабатывало бы в полдень.

import { zonedParts, zonedTimeToInstant, zonedWeekday } from '@avateam/shared';

/** Разобранное расписание: интервал либо точка времени суток. */
export type ScheduleSpec =
  | { kind: 'interval'; intervalMs: number }
  | { kind: 'daily'; hour: number; minute: number; daysOfWeek: readonly number[] | null };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MIN_INTERVAL_MS = MINUTE_MS; // не чаще раза в минуту

/** Человеческое перечисление поддерживаемых форм — для сообщений об ошибке. */
export const SCHEDULE_HELP =
  'Поддерживаются интервалы («*/5 * * * *», «0 */2 * * *», «every 5 minutes», «15m», «2h», «1d») '
  + 'и время суток («0 9 * * *» — каждый день в 9:00, «30 8 * * 1-5» — по будням в 8:30). '
  + 'Числа дня месяца и месяца не поддерживаются.';

/**
 * Разбирает расписание. Возвращает null, если строка не распознана —
 * вызывающий обязан сказать об этом человеку, а не пропустить воркфлоу молча.
 */
export function parseSchedule(cron: string | undefined): ScheduleSpec | null {
  if (!cron) return null;
  const text = cron.trim().toLowerCase().replace(/\s+/g, ' ');

  const parts = text.split(' ');
  if (parts.length === 5) return parseCron(parts as [string, string, string, string, string]);
  return parseHuman(text);
}

/** Интервал не бывает чаще раза в минуту: тик планировщика всё равно минутный. */
function interval(ms: number): ScheduleSpec {
  return { kind: 'interval', intervalMs: ms < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : ms };
}

/** «*&#47;N» → N. Иначе null. */
function everyN(field: string): number | null {
  const m = /^\*\/(\d+)$/.exec(field);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Целое поле cron в диапазоне [min, max]; иначе null. */
function plainInt(field: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(field)) return null;
  const n = Number(field);
  return n >= min && n <= max ? n : null;
}

/**
 * Дни недели из поля cron: '*' → каждый день (null), иначе список/диапазоны
 * («1-5», «1,3,5», «0»). Воскресенье пишут и как 0, и как 7 — сводим к 0.
 */
function parseDaysOfWeek(field: string): readonly number[] | null | 'invalid' {
  if (field === '*') return null;
  const days = new Set<number>();
  for (const chunk of field.split(',')) {
    const range = /^(\d+)-(\d+)$/.exec(chunk);
    if (range) {
      const from = plainInt(range[1] ?? '', 0, 7);
      const to = plainInt(range[2] ?? '', 0, 7);
      if (from === null || to === null || from > to) return 'invalid';
      for (let d = from; d <= to; d += 1) days.add(d % 7);
      continue;
    }
    const one = plainInt(chunk, 0, 7);
    if (one === null) return 'invalid';
    days.add(one % 7);
  }
  return days.size > 0 ? [...days].sort((a, b) => a - b) : 'invalid';
}

/** Пятипольный cron. Поддерживаются «каждые N» и время суток. */
function parseCron(parts: [string, string, string, string, string]): ScheduleSpec | null {
  const [min, hour, dom, mon, dow] = parts;
  // Числа дня месяца и месяца превратили бы расписание в календарь — движок
  // такого не держит, и делать вид, что держит, нельзя.
  if (dom !== '*' || mon !== '*') return null;

  const days = parseDaysOfWeek(dow);
  if (days === 'invalid') return null;

  // Время суток: минута и час заданы числами.
  const hourAt = plainInt(hour, 0, 23);
  const minuteAt = plainInt(min, 0, 59);
  if (hourAt !== null && minuteAt !== null) {
    return { kind: 'daily', hour: hourAt, minute: minuteAt, daysOfWeek: days };
  }

  // Интервал имеет смысл только «каждый день»: «каждые 5 минут по понедельникам» —
  // это уже окно, а не интервал, и движок его не удержит.
  if (days !== null) return null;

  if (hour === '*') {
    if (min === '*') return interval(MINUTE_MS);            // каждую минуту
    if (min === '0') return interval(HOUR_MS);              // в начале каждого часа
    const n = everyN(min);
    // «30 * * * *» — это «каждый час в :30». Движок считает интервалы и в :30
    // не попадёт, а молча сдвинуть минуту — та же подмена смысла, от которой
    // и уходим: пусть человек получит внятный отказ.
    return n === null ? null : interval(n * MINUTE_MS);     // каждые N минут
  }
  // Час задан звёздочкой с шагом — интервалом это остаётся только при минуте 0
  // (её уже разобрал блок времени суток, если час был числом).
  if (min === '0') {
    const n = everyN(hour);
    return n === null ? null : interval(n * HOUR_MS);       // каждые N часов
  }
  return null;
}

/** Словесные и краткие формы: 'every 5 minutes', '15m', '2h', '1d'. */
function parseHuman(text: string): ScheduleSpec | null {
  const every = /^every (\d+) ?(minute|minutes|min|hour|hours|h|day|days|d)$/.exec(text);
  const short = /^(\d+) ?(m|h|d)$/.exec(text);
  const m = every ?? short;
  if (!m) return null;

  const n = Number(m[1]);
  if (!Number.isInteger(n) || n <= 0) return null;
  const unit = m[2] ?? '';

  if (unit.startsWith('h')) return interval(n * HOUR_MS);
  if (unit.startsWith('d')) return interval(n * DAY_MS);
  return interval(n * MINUTE_MS); // minutes/min/m
}

/** Что планировщик знает о воркфлоу к моменту проверки. */
export interface ScheduleState {
  /** Время последнего планового запуска; null — не запускался ни разу. */
  lastRunAt: Date | null;
  /** Когда воркфлоу создан — точка отсчёта по умолчанию. */
  createdAt: Date;
  /**
   * Момент последнего включения автоматизации или изменения расписания (#561).
   * Служит нижней границей расчёта, чтобы включение или перенос cron никогда
   * не запускали автоматизацию задним числом по прошедшим слотам.
   */
  anchoredAt?: Date | null;
}

/** Наиболее поздняя валидная дата из переданных; null если валидных нет. */
function maxDate(...dates: Array<Date | null | undefined>): Date | null {
  let best: Date | null = null;
  for (const d of dates) {
    if (!d || Number.isNaN(d.getTime())) continue;
    if (!best || d.getTime() > best.getTime()) best = d;
  }
  return best;
}

/**
 * Наступил ли срок запуска.
 *
 * Интервал: отсчитывается от последнего планового запуска или якоря включения/
 * смены расписания (что позже). Если ни того, ни другого нет (легаси-запись без
 * якоря) — срабатывает на первом тике, дальше «прошло ли N с прошлого раза».
 *
 * Время суток: точка отсчёта — максимум из последнего планового запуска, якоря
 * включения/изменения расписания и времени создания воркфлоу. Включение в 15:00
 * правила «каждый день в 9:00» или перенос расписания с 9:00 на 14:00 в 15:00
 * ждёт следующей точки после сохранения, а не срабатывает задним числом.
 */
export function isDue(spec: ScheduleSpec, state: ScheduleState, now: Date, tz: string): boolean {
  if (spec.kind === 'interval') {
    const baseline = maxDate(state.lastRunAt, state.anchoredAt);
    if (!baseline) return true;
    return now.getTime() - baseline.getTime() >= spec.intervalMs;
  }
  const since = maxDate(state.lastRunAt, state.anchoredAt, state.createdAt) ?? state.createdAt;
  const last = lastOccurrence(spec, now, tz);
  return last !== null && last.getTime() > since.getTime();
}

/**
 * Ближайшая точка расписания НЕ ПОЗЖЕ now, в поясе аккаунта. null — если в
 * пределах недели такой точки нет (бывает только у пустого набора дней).
 */
function lastOccurrence(
  spec: Extract<ScheduleSpec, { kind: 'daily' }>, now: Date, tz: string
): Date | null {
  const today = zonedParts(now, tz);
  // Достаточно оглянуться на неделю назад: набор дней недели повторяется.
  for (let back = 0; back <= 7; back += 1) {
    const day = zonedTimeToInstant(
      tz, today.year, today.month, today.day - back, spec.hour, spec.minute
    );
    if (day.getTime() > now.getTime()) continue; // сегодняшняя точка ещё не наступила
    if (spec.daysOfWeek === null || spec.daysOfWeek.includes(zonedWeekday(day, tz))) return day;
  }
  return null;
}
