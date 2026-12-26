// Часовой пояс аккаунта: перевод между моментом времени и «местными» сутками.
//
// Сервер живёт в UTC, а компания — нет. Пока «сегодня» считалось по часам
// сервера, задача со сроком в 01:00 по Москве попадала во ВЧЕРАШНИЙ день, а
// расписание «каждый день в 9:00» срабатывало в полдень. Отсюда — явный пояс
// аккаунта и эти функции: всё, что говорит «сегодня» или «в девять утра»,
// обязано считать в нём.
//
// Реализация на Intl, без библиотек: сдвиг пояса берём у самой платформы,
// поэтому переходы на летнее время и исторические сдвиги учитываются сами.

import { t } from './i18n/core.js';

/** Пояс по умолчанию, если у аккаунта он не задан. */
export const DEFAULT_TIMEZONE = 'UTC';

/** Пояс организации, которую так и не настроили: умолчание UTC и его синонимы. */
const UNSET_ZONES = new Set(['UTC', 'Etc/UTC', 'Etc/GMT', 'GMT', 'Etc/Universal', 'Etc/Zulu']);

export function isUnsetTimezone(tz: string): boolean {
  return UNSET_ZONES.has(tz);
}

/**
 * Пояс, в котором человек видит «сегодня»: личный, затем пояс организации, а
 * если она осталась на умолчании UTC — пояс браузера. То же правило, что у
 * интерфейса (жучок №106). Сервер его не знал и считал по UTC: быстрая задача
 * без даты получала срок «завтра 08:59» (№210), ассистент называл сроки на день
 * раньше (№204), CSV писал время по UTC (№206).
 */
export function resolveUserTimeZone(zones: {
  personal: string | null;
  organization: string;
  client: string | null;
}): string {
  if (zones.personal) return zones.personal;
  if (isUnsetTimezone(zones.organization) && zones.client && isValidTimezone(zones.client)) return zones.client;
  return zones.organization;
}

/** Разложенное местное время. */
export interface ZonedParts {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Проверить, что платформа знает такой пояс (иначе Intl бросит RangeError). */
export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  const cached = FORMATTERS.get(tz);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  FORMATTERS.set(tz, created);
  return created;
}

/** Местное время момента в поясе. */
export function zonedParts(instant: Date, tz: string): ZonedParts {
  const parts = formatterFor(tz).formatToParts(instant);
  const get = (type: string): number => {
    const found = parts.find((p) => p.type === type)?.value ?? '0';
    return Number(found);
  };
  // В en-US полночь приходит как «24» — приводим к 0, иначе сутки съезжают.
  const hour = get('hour') % 24;
  return {
    year: get('year'), month: get('month'), day: get('day'),
    hour, minute: get('minute'), second: get('second'),
  };
}

/** Сдвиг пояса относительно UTC в этот момент (мс). */
function offsetMs(instant: Date, tz: string): number {
  const p = zonedParts(instant, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  // Миллисекунды Intl не отдаёт — возвращаем их на место, иначе сдвиг «дрожит».
  return asUtc - (instant.getTime() - instant.getMilliseconds());
}

/**
 * Момент времени по местным дате и времени пояса.
 *
 * Считаем в два прохода: первая догадка берёт сдвиг «на глаз», вторая уточняет
 * его уже рядом с искомым моментом. Без этого дата у границы перехода на летнее
 * время уезжает на час.
 */
export function zonedTimeToInstant(
  tz: string,
  year: number, month: number, day: number,
  hour = 0, minute = 0, second = 0
): Date {
  const naive = Date.UTC(year, month - 1, day, hour, minute, second);
  const first = new Date(naive - offsetMs(new Date(naive), tz));
  return new Date(naive - offsetMs(first, tz));
}

/**
 * Первый существующий момент календарного дня. При переводе часов в полночь
 * день может начинаться в 01:00; обычный пересчёт 00:00 тогда возвращал вчера.
 * Полностью пропущенные сутки (например, Apia 2011-12-30) не подменяем соседними.
 */
export function zonedDateStart(tz: string, year: number, month: number, day: number): Date {
  const naive = new Date(0);
  naive.setUTCFullYear(year, month - 1, day);
  naive.setUTCHours(0, 0, 0, 0);
  if (![year, month, day].every(Number.isInteger) || year <= 0 ||
    !Number.isFinite(naive.getTime()) || naive.getUTCFullYear() !== year ||
    naive.getUTCMonth() + 1 !== month || naive.getUTCDate() !== day || !isValidTimezone(tz)) {
    throw new RangeError(t('Некорректная календарная дата или часовой пояс'));
  }
  const sameDay = (at: number): boolean => {
    const p = zonedParts(new Date(at), tz);
    return p.year === year && p.month === month && p.day === day;
  };
  const guessed = zonedTimeToInstant(tz, year, month, day);
  const p = zonedParts(guessed, tz);
  const hourMs = 3_600_000;
  if (p.year === year && p.month === month && p.day === day &&
    p.hour === 0 && p.minute === 0 && p.second === 0 &&
    !sameDay(guessed.getTime() - 1) && !sameDay(guessed.getTime() - hourMs)) return guessed;

  // ±36 часов перекрывают IANA-сдвиги и смену даты; почасовая выборка ограничена
  // 73 пробами и нужна только при отсутствии/повторе полуночи. Затем ищем границу
  // в предыдущем часе до миллисекунды, сохраняя самый ранний момент нужного дня.
  const from = naive.getTime() - 36 * hourMs;
  const to = naive.getTime() + 36 * hourMs;
  for (let sample = from; sample <= to; sample += hourMs) {
    if (!sameDay(sample)) continue;
    let before = sample - hourMs;
    let inside = sample;
    while (inside - before > 1) {
      const mid = Math.floor((before + inside) / 2);
      if (sameDay(mid)) inside = mid;
      else before = mid;
    }
    return new Date(inside);
  }
  throw new RangeError(t('Календарный день {date} не существует в поясе {tz}', {
    date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    tz,
  }));
}

/** Начало местных суток (момент времени), в которые попадает instant. */
export function zonedDayStart(instant: Date, tz: string): Date {
  const p = zonedParts(instant, tz);
  return zonedTimeToInstant(tz, p.year, p.month, p.day);
}

/** День недели по местному времени: 0 — воскресенье. */
export function zonedWeekday(instant: Date, tz: string): number {
  const p = zonedParts(instant, tz);
  // Date.UTC от местных Y-M-D даёт тот же день недели, что и местный календарь.
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
}
