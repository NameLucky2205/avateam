// Генерация файла встречи (.ics) по RFC 5545: скачивание и почтовые приглашения.
// Парсинг чужих календарей — в ical.ts; здесь обратная операция.
//
// METHOD:REQUEST + ATTENDEE с RSVP — почтовые клиенты (Outlook, Apple Mail,
// Яндекс, Gmail) показывают такое письмо как приглашение с кнопками
// «Принять / Отклонить» и кладут встречу в календарь получателя.

import { zonedParts } from '@avateam/shared';

export interface IcsAttendee {
  email: string;
  name?: string | null;
}

export interface IcsEventInput {
  uid: string;
  title: string;
  startAt: Date;
  endAt: Date | null;
  allDay: boolean;
  /** Пояс личного календаря, в котором лежит календарная дата all-day. */
  timeZone?: string;
  location?: string | null;
  description?: string | null;
  organizer?: IcsAttendee | null;
  attendees?: readonly IcsAttendee[];
  /** REQUEST — приглашение, CANCEL — отмена, PUBLISH — просто файл встречи. */
  method?: 'REQUEST' | 'CANCEL' | 'PUBLISH';
  /** Номер версии встречи: при изменениях увеличивается, клиенты обновляют событие. */
  sequence?: number;
}

const PRODID = '-//AVATEAM//Calendar//RU';
const DEFAULT_DURATION_MIN = 60;

/** UTC-штамп: 20260801T090000Z. */
function stampUtc(d: Date): string {
  return `${d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`;
}

/** Дата для событий «весь день»: 20260801. */
function stampDate(d: Date, timeZone = 'UTC'): string {
  const p = zonedParts(d, timeZone);
  return `${p.year}${String(p.month).padStart(2, '0')}${String(p.day).padStart(2, '0')}`;
}

const CONTROL_CHARS_RE = /[\x00-\x1F\x7F]/g;

/** Экранирование по RFC 5545: обратный слэш, точка с запятой, запятая, перевод строки. */
function esc(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(CONTROL_CHARS_RE, '');
}

/**
 * Кодирование значения параметра iCalendar (RFC 5545 §3.2 + RFC 6868):
 * ^ → ^^, переводы строк → ^n, двойная кавычка → ^', управляющие символы удаляются;
 * значения с разделителями (запятая, точка с запятой, двоеточие) заключаются в кавычки.
 */
function escParam(value: string): string {
  const encoded = value
    .replace(/\^/g, '^^')
    .replace(/\r\n|\r|\n/g, '^n')
    .replace(/"/g, "^'")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  return /[,;:]/.test(encoded) ? `"${encoded}"` : encoded;
}

/** Складывание длинных строк: не длиннее 75 октетов, продолжение — с пробела. */
function fold(line: string): string {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const out: string[] = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch, 'utf8') > 73) { out.push(cur); cur = ' '; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.join('\r\n');
}

function person(prefix: string, p: IcsAttendee, extra = ''): string {
  const cn = p.name?.trim() ? `;CN=${escParam(p.name.trim())}` : '';
  const email = p.email.trim().replace(CONTROL_CHARS_RE, '');
  return `${prefix}${cn}${extra}:mailto:${email}`;
}

/** Собрать текст .ics для одной встречи. */
export function buildIcs(input: IcsEventInput): string {
  const method = input.method ?? 'PUBLISH';
  const end = input.endAt
    ?? new Date(input.startAt.getTime() + DEFAULT_DURATION_MIN * 60_000);

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${PRODID}`,
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${input.uid.replace(CONTROL_CHARS_RE, '')}`,
    `DTSTAMP:${stampUtc(new Date())}`,
    `SEQUENCE:${input.sequence ?? 0}`,
  ];

  if (input.allDay) {
    // Храним местную полночь как момент. DATE обязан сохранять местные сутки,
    // в том числе в восточных поясах, где этот момент ещё во вчерашнем UTC.
    const timeZone = input.timeZone ?? 'UTC';
    const startDate = stampDate(input.startAt, timeZone);
    let endDate = input.endAt ? stampDate(input.endAt, timeZone) : '';
    if (!endDate || endDate <= startDate) {
      const p = zonedParts(input.startAt, timeZone);
      endDate = stampDate(new Date(Date.UTC(p.year, p.month - 1, p.day + 1)));
    }
    lines.push(`DTSTART;VALUE=DATE:${startDate}`);
    lines.push(`DTEND;VALUE=DATE:${endDate}`);
  } else {
    lines.push(`DTSTART:${stampUtc(input.startAt)}`);
    lines.push(`DTEND:${stampUtc(end)}`);
  }

  lines.push(`SUMMARY:${esc(input.title)}`);
  if (input.location) lines.push(`LOCATION:${esc(input.location)}`);
  if (input.description) lines.push(`DESCRIPTION:${esc(input.description)}`);
  if (input.organizer?.email) lines.push(person('ORGANIZER', input.organizer));
  for (const a of input.attendees ?? []) {
    if (!a.email) continue;
    lines.push(person('ATTENDEE', a, ';ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE'));
  }
  if (method === 'CANCEL') lines.push('STATUS:CANCELLED');

  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/** Имя файла для скачивания: «Планёрка-2026-08-01.ics», без опасных символов. */
export function icsFileName(title: string, startAt: Date, timeZone = 'UTC'): string {
  const safe = title.replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'встреча';
  const date = stampDate(startAt, timeZone);
  return `${safe}-${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}.ics`;
}
