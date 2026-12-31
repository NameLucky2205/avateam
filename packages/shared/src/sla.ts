/**
 * Срок SLA обращения: по уровню клиента и в рабочем времени.
 *
 * Было (аудит 12.10.2026): срок считался круглосуточно и одинаково для всех —
 * лимит статуса (60 мин «Новое», 240 «В работе»); уровень клиента
 * («Приоритетный» по действующему договору) ни на что не влиял, а обращение,
 * пришедшее в пятницу вечером, к утру понедельника «просрочено».
 *
 * Стало: настройка «Настройки → Обращения → SLA» (account_settings
 * helpdesk.sla): рабочие дни и часы и лимиты по уровню. Пока не настроено —
 * всё как раньше.
 */
import { i18n, t } from './i18n/core.js';
import { isValidTimezone, zonedParts, zonedTimeToInstant } from './timezone.js';
import { isHoliday, isTransferredWorkingDay } from './work-calendar.js';

/** Канонические независимые от локали ключи уровней SLA клиента. В UI переводится только подпись через `t(key)`. */
export const SLA_LEVEL_KEYS = [
  i18n('Приоритетный'),
  i18n('Стандартный'),
  i18n('Базовый'),
] as const;

export type SlaLevelKey = (typeof SLA_LEVEL_KEYS)[number];

const SLA_LEVEL_ALIASES = new Map<string, SlaLevelKey>([
  ['приоритетный', 'Приоритетный'],
  ['priority', 'Приоритетный'],
  ['стандартный', 'Стандартный'],
  ['standard', 'Стандартный'],
  ['базовый', 'Базовый'],
  ['basic', 'Базовый'],
]);

/**
 * Приводит известные локализованные или устаревшие ключи уровней SLA
 * (например, `Priority` / `Standard` / `Basic`) к каноническому ключу.
 * Пользовательские названия возвращаются без изменений.
 */
export function canonicalSlaLevel(level: string): string {
  return SLA_LEVEL_ALIASES.get(level.trim().toLowerCase()) ?? level;
}

/** days — дни начала смены. Перенос окончания на завтра включается только явно. */
export interface SlaSchedule {
  timeZone: string;
  days: number[];
  from: string;
  to: string;
  overnight?: boolean;
  /** Учитывать производственный календарь РФ (праздники и рабочие субботы). Для 5/2 по умолчанию true. */
  holidays?: boolean;
}
export type SlaLevelLimits = Partial<Record<'new' | 'in_progress', number>>;
export interface SlaSettings { schedule: SlaSchedule | null; levels: Record<string, SlaLevelLimits> }
/** Статусы обращения для расчёта в настройках. Первый в списке — начальный для входящего. */
export interface TicketSlaStatus { key: string; name: string; minutes: number | null }

export const SLA_STATUS_KEYS = ['new', 'in_progress'] as const;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_LIMIT = 60 * 24 * 30;


const minutesOf = (hhmm: string): number => {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
};

function shiftError(from: number, to: number, overnight: unknown): string | null {
  if (from < 0 || to < 0) return t('Заполните время начала и окончания рабочего дня');
  if (overnight !== undefined && typeof overnight !== 'boolean') return t('Проверьте настройку ночной смены');
  if (overnight && to >= from) return t('Ночная смена должна длиться меньше суток. Укажите утреннее время окончания.');
  if (!overnight && to <= from) return t('Укажите окончание позже начала или включите окончание на следующий день.');
  return null;
}

/** Строгая проверка записи. При чтении старых данных действует мягкий разбор ниже. */
export function slaSettingsError(raw: unknown): string | null {
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!object(raw) || !object(raw.levels)) return t('Передайте лимиты уровней SLA');
  if (raw.schedule !== null && raw.schedule !== undefined) {
    const s = raw.schedule;
    if (!object(s)) return t('Проверьте расписание SLA');
    if (!Array.isArray(s.days) || !s.days.length || !s.days.every(d => Number.isInteger(d) && d >= 1 && d <= 7)) {
      return t('Выберите хотя бы один рабочий день');
    }
    if (typeof s.timeZone !== 'string' || !isValidTimezone(s.timeZone)) return t('Укажите действующий часовой пояс');
    if (typeof s.from !== 'string' || typeof s.to !== 'string') {
      return t('Заполните время начала и окончания рабочего дня');
    }
    const problem = shiftError(minutesOf(s.from), minutesOf(s.to), s.overnight);
    if (problem) return problem;
    if (s.holidays !== undefined && typeof s.holidays !== 'boolean') return t('Проверьте настройку учёта праздников');
  }
  if (Object.keys(raw.levels).length > 10) return t('Разрешено не больше 10 уровней SLA');
  for (const [level, limits] of Object.entries(raw.levels)) {
    if (!level.trim() || level.length > 40 || Object.hasOwn(Object.prototype, level) || !object(limits)) {
      return t('Проверьте название и настройки уровня SLA');
    }
    for (const [key, value] of Object.entries(limits)) {
      if (key !== 'new' && key !== 'in_progress') return t('Неизвестный статус в настройке SLA');
      if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > MAX_LIMIT)) {
        const status = key === 'new' ? t('Новое') : t('В работе');
        return t(
          'Для уровня «{level}» и статуса «{status}» укажите от 1 до {max} целых минут или оставьте поле пустым',
          { level: t(canonicalSlaLevel(level)), status, max: MAX_LIMIT },
        );
      }
    }
  }
  return null;
}

function parseSchedule(raw: unknown): SlaSchedule | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const days = Array.isArray(s.days) ? [...new Set(s.days.filter((d): d is number => Number.isInteger(d) && d >= 1 && d <= 7))] : [];
  const from = typeof s.from === 'string' ? s.from : '';
  const to = typeof s.to === 'string' ? s.to : '';
  const tz = typeof s.timeZone === 'string' ? s.timeZone : '';
  if (!days.length || !isValidTimezone(tz) || shiftError(minutesOf(from), minutesOf(to), s.overnight)) return null;
  return {
    timeZone: tz,
    days: days.sort(),
    from,
    to,
    ...(s.overnight === true ? { overnight: true } : {}),
    ...(typeof s.holidays === 'boolean' ? { holidays: s.holidays } : {}),
  };
}

function parseLimits(raw: unknown): SlaLevelLimits {
  if (!raw || typeof raw !== 'object') return {};
  const out: SlaLevelLimits = {};
  for (const key of SLA_STATUS_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (Number.isInteger(v) && (v as number) > 0 && (v as number) <= MAX_LIMIT) out[key] = v as number;
  }
  return out;
}

/** Настройка из хранилища — недоверенные данные: непонятное — «как раньше». */
export function parseSlaSettings(raw: unknown): SlaSettings {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const levels: Record<string, SlaLevelLimits> = {};
  if (r.levels && typeof r.levels === 'object' && !Array.isArray(r.levels)) {
    const canonicalEntries: Array<[string, SlaLevelLimits]> = [];
    const aliasEntries: Array<[string, SlaLevelLimits]> = [];
    for (const [level, limits] of Object.entries(r.levels as Record<string, unknown>).slice(0, 10)) {
      if (!level.trim() || Object.hasOwn(Object.prototype, level)) continue;
      const parsed = parseLimits(limits);
      if (!Object.keys(parsed).length) continue;
      const trimmed = level.slice(0, 40);
      const canonical = canonicalSlaLevel(trimmed);
      if (canonical === trimmed) canonicalEntries.push([canonical, parsed]);
      else aliasEntries.push([canonical, parsed]);
    }
    for (const [key, parsed] of aliasEntries) {
      levels[key] = { ...levels[key], ...parsed };
    }
    for (const [key, parsed] of canonicalEntries) {
      levels[key] = { ...levels[key], ...parsed };
    }
  }
  return { schedule: parseSchedule(r.schedule), levels };
}

/** Лимит в минутах: уровня клиента, иначе статуса; null — у статуса срока нет. */
export function slaMinutes(settings: SlaSettings, level: string | null | undefined, statusKey: string, statusLimit: number | null): number | null {
  if (statusLimit == null) return null;
  if (!level) return statusLimit;
  const status = statusKey as 'new' | 'in_progress';
  const direct = Object.hasOwn(settings.levels, level) ? settings.levels[level]?.[status] : undefined;
  if (direct !== undefined) return direct;
  const canonical = canonicalSlaLevel(level);
  if (canonical !== level && Object.hasOwn(settings.levels, canonical)) {
    const fromCanonical = settings.levels[canonical]?.[status];
    if (fromCanonical !== undefined) return fromCanonical;
  }
  for (const [key, limits] of Object.entries(settings.levels)) {
    if (canonicalSlaLevel(key) === canonical) {
      const fromAlias = limits?.[status];
      if (fromAlias !== undefined) return fromAlias;
    }
  }
  return statusLimit;
}

/** Если часы перескочили границу ночной смены, берём первый момент после скачка. */
function shiftBoundary(day: Date, minute: number, schedule: SlaSchedule): number {
  const tz = schedule.timeZone;
  const instant = zonedTimeToInstant(tz, day.getUTCFullYear(), day.getUTCMonth() + 1,
    day.getUTCDate(), Math.floor(minute / 60), minute % 60).getTime();
  if (!schedule.overnight) return instant;
  const expected = day.getTime() + minute * 60_000;
  const localTime = (at: number) => {
    const p = zonedParts(new Date(at), tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  };
  const shift = expected - localTime(instant);
  if (!shift) return instant;
  let before = Math.min(instant, instant + shift);
  let after = Math.max(instant, instant + shift);
  while (after - before > 1) {
    const mid = Math.floor((before + after) / 2);
    if (localTime(mid) < expected) before = mid;
    else after = mid;
  }
  return after;
}

function isWorkingShiftDay(day: Date, schedule: SlaSchedule, useRfCalendar: boolean): boolean {
  const dow = day.getUTCDay() || 7;
  if (useRfCalendar) {
    const isoDay = `${day.getUTCFullYear()}-${String(day.getUTCMonth() + 1).padStart(2, '0')}-${String(day.getUTCDate()).padStart(2, '0')}`;
    return isTransferredWorkingDay(isoDay) || (!isHoliday(isoDay) && schedule.days.includes(dow));
  }
  return schedule.days.includes(dow);
}

/** Прибавляет фактически доступное рабочее время, включая секунды и миллисекунды. */
export function addWorkingMinutes(startIso: string, minutes: number, schedule: SlaSchedule | null): string {
  const start = new Date(startIso);
  let remaining = minutes * 60_000;
  if (!schedule) return new Date(start.getTime() + remaining).toISOString();
  const from = minutesOf(schedule.from);
  const to = minutesOf(schedule.to);
  if (shiftError(from, to, schedule.overnight) || !schedule.days.length) throw new RangeError(t('Недопустимый график SLA'));

  const { timeZone, days, overnight } = schedule;
  // Производственный календарь РФ по умолчанию активен для стандартной пятидневки (Пн–Пт, дневная смена);
  // для сменных/круглосуточных графиков включается явно через schedule.holidays = true.
  const isFiveDayWeek = !overnight && days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d));
  const useRfCalendar = schedule.holidays ?? isFiveDayWeek;
  const local = zonedParts(start, timeZone);
  // Утром ещё может идти вчерашняя смена. Время следующего дня задаём по
  // местному календарю, поскольку от полуночи до полуночи бывает 23 или 25 часов.
  const day = new Date(Date.UTC(local.year, local.month - 1, local.day - (overnight ? 1 : 0)));
  const end = overnight ? to + 24 * 60 : to;

  // Даже при графике «одна минута в неделю» даём полный лимит. При сбое
  // расчёта не возвращаем случайный нерабочий день как успешный результат.
  for (let step = 0; step < (MAX_LIMIT + 366) * 7; step++, day.setUTCDate(day.getUTCDate() + 1)) {
    if (!isWorkingShiftDay(day, schedule, useRfCalendar)) continue;
    const begin = Math.max(start.getTime(), shiftBoundary(day, from, schedule));
    const available = shiftBoundary(day, end, schedule) - begin;
    if (available <= 0) continue;
    if (remaining <= available) return new Date(begin + remaining).toISOString();
    remaining -= available;
  }
  throw new RangeError(t('Не удалось рассчитать срок в рабочем графике SLA'));
}

/**
 * Количество рабочих минут (с дробной частью до миллисекунд) в интервале [startIso, endIso].
 * Используется для сохранения остатка SLA при паузе «Ждёт клиента» (#469).
 */
export function workingMinutesBetween(startIso: string, endIso: string, schedule: SlaSchedule | null): number {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const startMs = start.getTime();
  const endMs = end.getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) throw new RangeError(t('Недопустимая дата для расчёта SLA'));
  if (!schedule) return endMs <= startMs ? 0 : (endMs - startMs) / 60_000;

  const from = minutesOf(schedule.from);
  const to = minutesOf(schedule.to);
  if (shiftError(from, to, schedule.overnight) || !schedule.days.length) throw new RangeError(t('Недопустимый график SLA'));
  if (endMs <= startMs) return 0;

  const { timeZone, days, overnight } = schedule;
  const isFiveDayWeek = !overnight && days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d));
  const useRfCalendar = schedule.holidays ?? isFiveDayWeek;
  const localStart = zonedParts(start, timeZone);
  const localEnd = zonedParts(end, timeZone);
  const day = new Date(Date.UTC(localStart.year, localStart.month - 1, localStart.day - (overnight ? 1 : 0)));
  const lastDayMs = Date.UTC(localEnd.year, localEnd.month - 1, localEnd.day + 1);
  const shiftEndMin = overnight ? to + 24 * 60 : to;

  const MAX_WORKING_DAYS = 10_000;
  let totalMs = 0;
  let scannedDays = 0;
  for (; day.getTime() <= lastDayMs; day.setUTCDate(day.getUTCDate() + 1)) {
    if (++scannedDays > MAX_WORKING_DAYS) throw new RangeError(t('Недопустимая дата для расчёта SLA'));
    if (!isWorkingShiftDay(day, schedule, useRfCalendar)) continue;
    const shiftStart = shiftBoundary(day, from, schedule);
    const shiftStop = shiftBoundary(day, shiftEndMin, schedule);
    if (shiftStart >= endMs) break;
    if (shiftStop <= startMs) continue;
    const overlapStart = Math.max(startMs, shiftStart);
    const overlapEnd = Math.min(endMs, shiftStop);
    if (overlapEnd > overlapStart) totalMs += overlapEnd - overlapStart;
  }
  return totalMs / 60_000;
}
