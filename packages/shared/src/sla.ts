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
import { t } from './i18n/core.js';
import { isValidTimezone, zonedParts, zonedTimeToInstant } from './timezone.js';
import { isHoliday, isTransferredWorkingDay } from './work-calendar.js';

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
          { level, status, max: MAX_LIMIT },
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
    for (const [level, limits] of Object.entries(r.levels as Record<string, unknown>).slice(0, 10)) {
      const parsed = parseLimits(limits);
      if (Object.keys(parsed).length) levels[level.slice(0, 40)] = parsed;
    }
  }
  return { schedule: parseSchedule(r.schedule), levels };
}

/** Лимит в минутах: уровня клиента, иначе статуса; null — у статуса срока нет. */
export function slaMinutes(settings: SlaSettings, level: string | null | undefined, statusKey: string, statusLimit: number | null): number | null {
  if (statusLimit == null) return null;
  const own = level ? settings.levels[level]?.[statusKey as 'new' | 'in_progress'] : undefined;
  return own ?? statusLimit;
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
    const dow = day.getUTCDay() || 7;
    if (useRfCalendar) {
      const isoDay = `${day.getUTCFullYear()}-${String(day.getUTCMonth() + 1).padStart(2, '0')}-${String(day.getUTCDate()).padStart(2, '0')}`;
      if (!isTransferredWorkingDay(isoDay) && (isHoliday(isoDay) || !days.includes(dow))) continue;
    } else if (!days.includes(dow)) {
      continue;
    }
    const begin = Math.max(start.getTime(), shiftBoundary(day, from, schedule));
    const available = shiftBoundary(day, end, schedule) - begin;
    if (available <= 0) continue;
    if (remaining <= available) return new Date(begin + remaining).toISOString();
    remaining -= available;
  }
  throw new RangeError(t('Не удалось рассчитать срок в рабочем графике SLA'));
}
