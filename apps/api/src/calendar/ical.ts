// Минимальный парсер iCalendar (RFC 5545) для VEVENT — достаточно для чтения
// событий из CalDAV-ответов. Поддержано: разворачивание свёрнутых строк,
// SUMMARY/LOCATION/UID, DTSTART/DTEND с формами UTC (…Z), локальной (наивной) и
// VALUE=DATE (события на весь день), IANA/Windows TZID и фиксированные VTIMEZONE.
// RRULE НЕ разворачивается (см. ограничение в
// caldav.ts) — для повторяющихся событий вернётся только мастер-экземпляр.

import { isValidTimezone, zonedDateStart, zonedParts, zonedTimeToInstant } from '@avateam/shared';

export interface ParsedEvent {
  title: string;
  startAt: string; // ISO 8601 (UTC)
  endAt: string | null; // ISO 8601 (UTC) либо null
  allDay: boolean;
  location: string | null;
  externalId: string | null; // UID
  sourceTimeZone?: string | null; // Разрешённый IANA-пояс либо явно объявленное смещение UTC.
}

/** Разворачивает свёрнутые строки (RFC 5545 §3.1: продолжение начинается с пробела/таба). */
function unfold(text: string): string[] {
  const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const lines: string[] = [];
  for (const line of rawLines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && lines.length > 0) {
      lines[lines.length - 1] += line.slice(1);
    } else {
      lines.push(line);
    }
  }
  return lines;
}

interface RawProp {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Разбирает строку «NAME;PARAM=val:VALUE» на имя, параметры и значение. */
function parseLine(line: string): RawProp | null {
  const parts: string[] = [];
  let quoted = false;
  let start = 0;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    if (quoted) continue;
    if (line[i] === ';') {
      parts.push(line.slice(start, i));
      start = i + 1;
    } else if (line[i] === ':') {
      parts.push(line.slice(start, i));
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const value = line.slice(colon + 1);
  const name = (parts[0] ?? '').toUpperCase();
  const params: Record<string, string> = {};
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined) continue;
    const eq = part.indexOf('=');
    if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1);
  }
  return { name, params, value };
}

interface ParsedDate {
  iso: string;
  allDay: boolean;
  sourceTimeZone: string;
  civil: { year: number; month: number; day: number; hour: number; minute: number; second: number };
  ianaTimeZone: string | null;
}

interface ParsedDuration {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

type TimeZoneDefinition = { kind: 'fixed'; offsetSeconds: number } | { kind: 'varying' | 'invalid' };
type ResolvedTimeZone = { kind: 'iana'; name: string } | { kind: 'fixed'; offsetSeconds: number; name: string };

// CLDR territory=001: https://github.com/unicode-org/cldr/blob/main/common/supplemental/windowsZones.xml
// Неизвестные названия не расширяем эвристикой: у Windows «Standard» бывает пояс с DST.
const WINDOWS_TIME_ZONES: Readonly<Record<string, string>> = {
  'Russian Standard Time': 'Europe/Moscow',
  'Yakutsk Standard Time': 'Asia/Yakutsk',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Eastern Standard Time': 'America/New_York',
  'GMT Standard Time': 'Europe/London',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Tokyo Standard Time': 'Asia/Tokyo',
};

function timezoneName(value: string): string {
  return value.replace(/^"|"$/g, '').trim();
}

/** Проверка UTC-OFFSET по RFC 5545 §3.3.14, включая запрет отрицательного нуля. */
function parseOffset(value: string): number | null {
  const match = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4] ?? 0);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const seconds = hour * 3600 + minute * 60 + second;
  if (seconds === 0 && match[1] === '-') return null;
  return seconds * (match[1] === '-' ? -1 : 1);
}

function fixedOffsetName(offset: number): string {
  const absolute = Math.abs(offset);
  const two = (value: number) => String(value).padStart(2, '0');
  const seconds = absolute % 60;
  return `UTC${offset < 0 ? '-' : '+'}${two(Math.floor(absolute / 3600))}:${two(Math.floor(absolute / 60) % 60)}` +
    (seconds ? `:${two(seconds)}` : '');
}

/** Проверяет календарные компоненты без применения пояса. */
function naiveDateTime(value: string): { date: Date; numbers: number[]; utc: boolean } | null {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(value);
  if (!match) return null;
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z`);
  const numbers = match.slice(1, 7).map(Number);
  const actual = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(),
    date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()];
  if (Number.isNaN(date.getTime()) || actual.some((part, index) => part !== numbers[index])) return null;
  return { date, numbers, utc: Boolean(match[7]) };
}

/** Постоянное смещение безопасно лишь при полных и одинаковых FROM/TO у всех observance. */
function parseTimeZoneDefinitions(lines: string[]): Map<string, TimeZoneDefinition> {
  const definitions = new Map<string, TimeZoneDefinition>();
  let current: { id: string | null; offsets: number[]; invalid: boolean; count: number } | null = null;
  let observance: { type: string; from: number | null; to: number | null; start: boolean } | null = null;

  const store = () => {
    if (!current?.id) return;
    const firstOffset = current.offsets[0];
    let definition: TimeZoneDefinition;
    if (current.invalid || observance || current.count === 0 || definitions.has(current.id)) {
      definition = { kind: 'invalid' };
    } else if (current.offsets.every((offset) => offset === firstOffset)) {
      definition = { kind: 'fixed', offsetSeconds: firstOffset! };
    } else {
      definition = { kind: 'varying' };
    }
    definitions.set(current.id, definition);
  };

  for (const line of lines) {
    const prop = parseLine(line.trimEnd());
    if (!prop) {
      if (current && line.trim()) current.invalid = true;
      continue;
    }
    if (prop.name === 'BEGIN' && prop.value === 'VTIMEZONE') {
      if (current) { current.invalid = true; store(); }
      current = { id: null, offsets: [], invalid: false, count: 0 };
      observance = null;
      continue;
    }
    if (!current) continue;
    if (prop.name === 'END' && prop.value === 'VTIMEZONE') {
      store();
      current = null;
      observance = null;
    } else if (prop.name === 'BEGIN' && (prop.value === 'STANDARD' || prop.value === 'DAYLIGHT')) {
      if (observance) current.invalid = true;
      observance = { type: prop.value, from: null, to: null, start: false };
    } else if (prop.name === 'END' && (prop.value === 'STANDARD' || prop.value === 'DAYLIGHT')) {
      if (!observance || observance.type !== prop.value || !observance.start ||
        observance.from === null || observance.to === null) {
        current.invalid = true;
      } else {
        current.offsets.push(observance.from, observance.to);
        current.count++;
      }
      observance = null;
    } else if (prop.name === 'BEGIN' || prop.name === 'END') {
      current.invalid = true;
    } else if (observance) {
      if (prop.name === 'TZOFFSETFROM' || prop.name === 'TZOFFSETTO') {
        const key = prop.name === 'TZOFFSETFROM' ? 'from' : 'to';
        const offset = parseOffset(prop.value);
        if (observance[key] !== null || offset === null) current.invalid = true;
        observance[key] = offset;
      } else if (prop.name === 'DTSTART') {
        const start = naiveDateTime(prop.value.trim());
        if (observance.start || !start || start.utc || prop.params.TZID || prop.params.VALUE === 'DATE') current.invalid = true;
        observance.start = Boolean(start && !start.utc);
      }
    } else if (prop.name === 'TZID') {
      const id = timezoneName(prop.value);
      if (current.id || !id) current.invalid = true;
      current.id = id || null;
    }
  }
  if (current) { current.invalid = true; store(); }
  return definitions;
}

function resolveTimeZone(name: string, definitions: Map<string, TimeZoneDefinition>): ResolvedTimeZone | null {
  if (isValidTimezone(name)) return { kind: 'iana', name };
  const definition = definitions.get(name);
  if (definition?.kind === 'invalid') return null;
  if (definition?.kind === 'fixed') {
    return { kind: 'fixed', offsetSeconds: definition.offsetSeconds, name: fixedOffsetName(definition.offsetSeconds) };
  }
  const mapped = Object.hasOwn(WINDOWS_TIME_ZONES, name) ? WINDOWS_TIME_ZONES[name] : undefined;
  return mapped && isValidTimezone(mapped) ? { kind: 'iana', name: mapped } : null;
}

/** Снимает экранирование текстовых значений iCal (RFC 5545 §3.3.11) за один проход. */
function unescapeText(v: string): string {
  return v.replace(/\\([\\,;nN])/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch));
}

const MAX_DURATION_DAYS = 36_500;

/** Разбирает положительный RFC 5545 DURATION (§3.3.6) для VEVENT; отрицательные/нулевые/битые → null. */
function parseDuration(raw: string): ParsedDuration | null {
  const v = raw.trim();
  const weekMatch = /^\+?P(\d+)W$/i.exec(v);
  if (weekMatch) {
    const weeks = Number(weekMatch[1]);
    if (!Number.isSafeInteger(weeks) || weeks <= 0) return null;
    const days = weeks * 7;
    return Number.isSafeInteger(days) && days <= MAX_DURATION_DAYS
      ? { days, hours: 0, minutes: 0, seconds: 0 }
      : null;
  }
  const match = /^\+?P(?:(\d+)D)?(T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(v);
  if (!match) return null;
  const [, dRaw, tPart, hRaw, mRaw, sRaw] = match;
  if (tPart && !hRaw && !mRaw && !sRaw) return null;
  if (!dRaw && !hRaw && !mRaw && !sRaw) return null;
  const days = dRaw ? Number(dRaw) : 0;
  const hours = hRaw ? Number(hRaw) : 0;
  const minutes = mRaw ? Number(mRaw) : 0;
  const seconds = sRaw ? Number(sRaw) : 0;
  if (![days, hours, minutes, seconds].every(Number.isSafeInteger)) return null;
  if (days > MAX_DURATION_DAYS) return null;
  if (days === 0 && hours === 0 && minutes === 0 && seconds === 0) return null;
  return { days, hours, minutes, seconds };
}

/** Вычисляет окончание события из DTSTART + DURATION с учётом all-day и DST (RFC 5545 §3.3.6, §3.6.1). */
function applyDuration(start: ParsedDate, duration: ParsedDuration): string | null {
  const startMs = Date.parse(start.iso);
  if (!Number.isFinite(startMs)) return null;
  const timeMs = ((duration.hours * 3600) + (duration.minutes * 60) + duration.seconds) * 1000;
  if (!Number.isFinite(timeMs)) return null;

  if (start.allDay) {
    if (timeMs !== 0 || duration.days <= 0) return null;
    const shifted = new Date(0);
    shifted.setUTCFullYear(start.civil.year, start.civil.month - 1, start.civil.day + duration.days);
    if (!Number.isFinite(shifted.getTime())) return null;
    try {
      const end = zonedDateStart(
        start.sourceTimeZone,
        shifted.getUTCFullYear(),
        shifted.getUTCMonth() + 1,
        shifted.getUTCDate(),
      );
      return end.getTime() > startMs ? end.toISOString() : null;
    } catch (error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
  }

  let baseMs = startMs;
  if (duration.days > 0) {
    if (start.ianaTimeZone) {
      const shifted = new Date(0);
      shifted.setUTCFullYear(start.civil.year, start.civil.month - 1, start.civil.day + duration.days);
      if (!Number.isFinite(shifted.getTime())) return null;
      try {
        const nominal = zonedTimeToInstant(
          start.ianaTimeZone,
          shifted.getUTCFullYear(),
          shifted.getUTCMonth() + 1,
          shifted.getUTCDate(),
          start.civil.hour,
          start.civil.minute,
          start.civil.second,
        );
        if (!Number.isFinite(nominal.getTime())) return null;
        baseMs = nominal.getTime();
      } catch (err) {
        if (err instanceof RangeError) return null;
        throw err;
      }
    } else {
      baseMs = startMs + duration.days * 86_400_000;
    }
  }

  const endMs = baseMs + timeMs;
  if (!Number.isFinite(endMs) || endMs <= startMs) return null;
  const end = new Date(endMs);
  return Number.isNaN(end.getTime()) ? null : end.toISOString();
}

/**
 * Парсит дату-время iCal в ISO (UTC).
 *   • «YYYYMMDD» (VALUE=DATE) → начало суток в переданном поясе, allDay=true.
 *     Без пояса остаётся UTC-контейнер даты для провайдеров внешних календарей.
 *   • «YYYYMMDDТHHMMSSZ» → UTC.
 *   • «YYYYMMDDТHHMMSS» → TZID либо явно заданный пояс для floating time.
 * Неизвестный TZID не подменяем UTC: это перенесло бы встречу на другое время.
 * Возвращает null, если значение не распознано.
 */
function parseICalDate(
  value: string, params: Record<string, string>, floatingTimeZone: string,
  definitions: Map<string, TimeZoneDefinition>,
): ParsedDate | null {
  const v = value.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (dateOnly || params.VALUE === 'DATE') {
    const m = dateOnly;
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const iso = `${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime()) || d.getUTCFullYear() !== year ||
      d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day ||
      !isValidTimezone(floatingTimeZone)) return null;
    try {
      const start = zonedDateStart(floatingTimeZone, year, month, day);
      return {
        iso: start.toISOString(),
        allDay: true,
        sourceTimeZone: floatingTimeZone,
        civil: { year, month, day, hour: 0, minute: 0, second: 0 },
        ianaTimeZone: floatingTimeZone,
      };
    } catch (error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
  }
  const parsed = naiveDateTime(v);
  if (!parsed) return null;
  const numbers = parsed.numbers;
  const civil = {
    year: numbers[0]!, month: numbers[1]!, day: numbers[2]!,
    hour: numbers[3]!, minute: numbers[4]!, second: numbers[5]!,
  };
  if (parsed.utc) {
    return { iso: parsed.date.toISOString(), allDay: false, sourceTimeZone: 'UTC', civil, ianaTimeZone: null };
  }
  const timeZone = resolveTimeZone(timezoneName(params.TZID ?? floatingTimeZone), definitions);
  if (!timeZone) return null;
  if (timeZone.kind === 'fixed') {
    return {
      iso: new Date(parsed.date.getTime() - timeZone.offsetSeconds * 1000).toISOString(),
      allDay: false,
      sourceTimeZone: timeZone.name,
      civil,
      ianaTimeZone: null,
    };
  }
  const instant = zonedTimeToInstant(timeZone.name, civil.year, civil.month, civil.day, civil.hour, civil.minute, civil.second);
  const actual = zonedParts(instant, timeZone.name);
  // Час в промежутке перехода DST не существует: не переносим его автоматически.
  if ([actual.year, actual.month, actual.day, actual.hour, actual.minute, actual.second]
    .some((part, index) => part !== numbers[index])) return null;
  return { iso: instant.toISOString(), allDay: false, sourceTimeZone: timeZone.name, civil, ianaTimeZone: timeZone.name };
}

/**
 * Извлекает все VEVENT из iCalendar-текста. Возвращает массив ParsedEvent.
 * События без валидного DTSTART пропускаются. Свойства вложенных подкомпонентов
 * (например, BEGIN:VALARM … END:VALARM) игнорируются.
 */
export function parseVEvents(icalText: string, floatingTimeZone = 'UTC'): ParsedEvent[] {
  const lines = unfold(icalText);
  const definitions = parseTimeZoneDefinitions(lines);
  const events: ParsedEvent[] = [];

  let cur: {
    summary: string;
    location: string | null;
    uid: string | null;
    start: ParsedDate | null;
    end: ParsedDate | null;
    duration: ParsedDuration | null;
  } | null = null;
  const nestedComponents: string[] = [];

  const finalize = () => {
    if (cur && cur.start) {
      const endAt = cur.end
        ? cur.end.iso
        : (cur.duration ? applyDuration(cur.start, cur.duration) : null);
      events.push({
        title: cur.summary || '(без названия)',
        startAt: cur.start.iso,
        endAt,
        allDay: cur.start.allDay,
        location: cur.location,
        externalId: cur.uid,
        sourceTimeZone: cur.start.sourceTimeZone,
      });
    }
    cur = null;
    nestedComponents.length = 0;
  };

  for (const line of lines) {
    const trimmed = line.trimEnd();
    const prop = parseLine(trimmed);
    if (!prop) continue;

    if (prop.name === 'BEGIN') {
      const comp = prop.value.trim().toUpperCase();
      if (!cur) {
        if (comp === 'VEVENT') {
          cur = { summary: '', location: null, uid: null, start: null, end: null, duration: null };
          nestedComponents.length = 0;
        }
      } else {
        nestedComponents.push(comp);
      }
      continue;
    }

    if (prop.name === 'END') {
      if (!cur) continue;
      const comp = prop.value.trim().toUpperCase();
      if (nestedComponents.length === 0) {
        if (comp === 'VEVENT') finalize();
      } else if (nestedComponents[nestedComponents.length - 1] === comp) {
        nestedComponents.pop();
      } else if (comp === 'VEVENT' && !nestedComponents.includes('VEVENT')) {
        finalize();
      } else {
        const idx = nestedComponents.lastIndexOf(comp);
        if (idx >= 0) nestedComponents.length = idx;
      }
      continue;
    }

    if (!cur || nestedComponents.length > 0) continue;

    switch (prop.name) {
      case 'SUMMARY':
        cur.summary = unescapeText(prop.value);
        break;
      case 'LOCATION':
        cur.location = unescapeText(prop.value) || null;
        break;
      case 'UID':
        cur.uid = prop.value.trim() || null;
        break;
      case 'DTSTART':
        cur.start = parseICalDate(prop.value, prop.params, floatingTimeZone, definitions);
        break;
      case 'DTEND':
        cur.end = parseICalDate(prop.value, prop.params, floatingTimeZone, definitions);
        break;
      case 'DURATION':
        cur.duration = parseDuration(prop.value);
        break;
      default:
        break;
    }
  }
  return events;
}
