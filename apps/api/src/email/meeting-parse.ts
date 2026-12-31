// Распознавание встречи в письме.
//
// Почтовые клиенты вроде Outlook показывают приглашение отдельным блоком с
// кнопкой «Добавить в календарь». У нас таких писем два вида:
//  1) настоящее приглашение — вложение .ics (его разбирает calendar/ical.ts);
//  2) обычное письмо со ссылкой на конференцию: СберДжаз, Телемост, Zoom,
//     Контур.Толк, Teams, Meet. Такие письма приходят чаще всего, и в них вся
//     нужная информация лежит текстом — ссылка, номер, ПИН, пароль.
//
// Разбор консервативный: если чего-то в письме нет, поле остаётся пустым.
// Придуманное время встречи хуже, чем его отсутствие.

import { isValidTimezone, zonedParts, zonedTimeToInstant } from '@avateam/shared';

/** Площадка видеоконференции. */
export type MeetingPlatform =
  | 'sberjazz' | 'telemost' | 'zoom' | 'teams' | 'meet'
  | 'kontur' | 'trueconf' | 'jitsi' | 'webinar' | 'other';

export interface MeetingInfo {
  platform: MeetingPlatform | null;
  platformName: string | null;
  joinUrl: string | null;        // ссылка «подключиться»
  conferenceId: string | null;   // номер конференции
  pin: string | null;            // ПИН-код
  password: string | null;       // пароль
  phone: string | null;          // телефон для подключения
  startAt: string | null;        // ISO, если время удалось определить
  endAt: string | null;
  title: string | null;
  links: string[];               // все ссылки письма (до 10)
  fromIcs: boolean;              // время взято из настоящего приглашения .ics
  sourceTimeZone?: string | null;
}

const PLATFORMS: ReadonlyArray<{ key: MeetingPlatform; name: string; re: RegExp }> = [
  { key: 'sberjazz', name: 'СберДжаз', re: /jazz\.sberbank\.ru|sberjazz/i },
  { key: 'telemost', name: 'Яндекс Телемост', re: /telemost\.(?:360\.)?yandex/i },
  { key: 'zoom', name: 'Zoom', re: /zoom\.(us|com)\/j\/|zoom\.(us|com)\/s\//i },
  { key: 'teams', name: 'Microsoft Teams', re: /teams\.microsoft\.com|teams\.live\.com/i },
  { key: 'meet', name: 'Google Meet', re: /meet\.google\.com/i },
  { key: 'kontur', name: 'Контур.Толк', re: /talk\.kontur\.ru|ktalk\.ru/i },
  { key: 'trueconf', name: 'TrueConf', re: /trueconf/i },
  { key: 'jitsi', name: 'Jitsi', re: /meet\.jit\.si/i },
  { key: 'webinar', name: 'Webinar.ru', re: /webinar\.ru|events\.webinar/i },
];

const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;

/** Все ссылки письма без дублей и без служебных «отписаться». */
export function extractLinks(text: string): string[] {
  const skip = /unsubscribe|отписаться|list-manage|mailchimp|\.(png|jpg|gif|css|js)(\?|$)/i;
  const seen = new Set<string>();
  for (const raw of text.match(URL_RE) ?? []) {
    const url = raw.replace(/[.,;]+$/, '');
    if (skip.test(url) || seen.has(url)) continue;
    seen.add(url);
    if (seen.size >= 10) break;
  }
  return [...seen];
}

/** Площадка по ссылкам и тексту письма. */
export function detectPlatform(text: string): { platform: MeetingPlatform; name: string } | null {
  for (const p of PLATFORMS) {
    if (p.re.test(text)) return { platform: p.key, name: p.name };
  }
  return null;
}

/** Ссылка на подключение: первая, ведущая на площадку. */
function joinLinkFor(links: readonly string[], platform: MeetingPlatform | null): string | null {
  if (!platform) return null;
  const rule = PLATFORMS.find((p) => p.key === platform);
  if (!rule) return null;
  return links.find((l) => rule.re.test(l)) ?? null;
}

/** Значение по подписи вида «Пин-код: 0220» — с русскими и английскими вариантами. */
function labelled(text: string, labels: readonly string[], valueRe: string): string | null {
  for (const label of labels) {
    const re = new RegExp(`${label}[^\\n:：]{0,20}[:：]\\s*(${valueRe})`, 'i');
    const m = re.exec(text);
    if (m?.[1]) return m[1].trim();
  }
  return null;
}

/**
 * Дата и время встречи из текста. Берём только явные указания: «03.08.2026 в 10:22»,
 * «3 августа в 15:00». Без года считаем ближайшую такую дату от `now`.
 */
export function detectMeetingTime(
  text: string,
  now: Date = new Date(),
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): { startAt: string | null; endAt: string | null } {
  const MONTHS = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
  const t = text.toLowerCase().replace(/ /g, ' ');
  const iso = /(\d{4})-(\d{2})-(\d{2})[t\s](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d{1,3})?)?(z|[+-]\d{2}:?\d{2})?/i.exec(t);
  const empty = { startAt: null, endAt: null };
  const tz = /мск|по москве|московск(?:ому|ое|ого)|moscow/i.test(t) ? 'Europe/Moscow' : timeZone;
  if (!isValidTimezone(tz) || Number.isNaN(now.getTime())) return empty;
  const offset = iso?.[6] ? /^([+-])(\d{2}):?(\d{2})$/.exec(iso[6])
    : /(?:utc|gmt)\s*([+-])(\d{1,2})(?::(\d{2}))?/i.exec(t);
  const offsetMinutes = iso?.[6]?.toLowerCase() === 'z' ? 0 : offset
    ? (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * (offset[1] === '-' ? -1 : 1)
    : null;
  if (offset && (Number(offset[2]) > 14 || Number(offset[3] ?? 0) > 59 || Math.abs(offsetMinutes!) > 840)) return empty;
  // Отправитель задаёт пояс явно; иначе используем пояс аккаунта/ручного ввода,
  // а не часов сервера. Проверка частей запрещает нормализацию «31 февраля».
  const make = (year: number, month: number, day: number, hour: number, minute: number): Date | null => {
    const naive = new Date(Date.UTC(year, month - 1, day, hour, minute));
    if (year < 1000 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59
      || naive.getUTCFullYear() !== year || naive.getUTCMonth() !== month - 1 || naive.getUTCDate() !== day) return null;
    if (offsetMinutes != null) return new Date(naive.getTime() - offsetMinutes * 60_000);
    const instant = zonedTimeToInstant(tz, year, month, day, hour, minute);
    const parts = zonedParts(instant, tz);
    return parts.year === year && parts.month === month && parts.day === day
      && parts.hour === hour && parts.minute === minute ? instant : null;
  };
  const localNow = offsetMinutes == null
    ? zonedParts(now, tz)
    : (() => {
      const shifted = new Date(now.getTime() + offsetMinutes * 60_000);
      return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
    })();
  let start: Date | null = null;
  let matched: RegExpExecArray | null = null;
  let dateParts: { year: number; month: number; day: number } | null = null;
  let explicitYear = true;

  const dotted = /(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?[^\d\n]{0,20}?(\d{1,2})[:.](\d{2})/.exec(t);
  const wordy = /(\d{1,2})\s+([а-яё]+)(?:\s+(\d{4}))?[^\d\n]{0,20}?(\d{1,2})[:.](\d{2})/.exec(t);
  // «послезавтра» проверяем до «завтра» и с границами слова, чтобы не ловить
  // подстроку «завтра» внутри «послезавтра» или «завтрак» (#642).
  const relative = /(?<![\p{L}\p{N}_])(послезавтра|завтра|сегодня)(?![\p{L}\p{N}_])[^\d\n]{0,20}?(\d{1,2}):(\d{2})/u.exec(t);
  if (iso) {
    matched = iso;
    dateParts = { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
    // Проверяем календарную дату даже для ISO: Date.parse нормализует неверный день.
    const valid = make(dateParts.year, dateParts.month, dateParts.day, Number(iso[4]), Number(iso[5]));
    start = valid && iso[6] ? new Date(iso[0].replace(' ', 'T')) : valid;
  } else if (dotted || wordy) {
    matched = dotted ?? wordy;
    const m = matched!;
    const month = dotted ? Number(m[2]) : MONTHS.findIndex((stem) => m[2]!.startsWith(stem) && (stem !== 'ма' || /^ма[йя]/.test(m[2]!))) + 1;
    explicitYear = Boolean(m[3]);
    dateParts = { year: Number(m[3] ?? localNow.year), month, day: Number(m[1]) };
    start = make(dateParts.year, month, dateParts.day, Number(m[4]), Number(m[5]));
  } else if (relative) {
    matched = relative;
    const dayOffset = relative[1] === 'послезавтра' ? 2 : relative[1] === 'завтра' ? 1 : 0;
    const date = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day + dayOffset));
    dateParts = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
    start = make(dateParts.year, dateParts.month, dateParts.day, Number(relative[2]), Number(relative[3]));
  }
  if (!start || Number.isNaN(start.getTime()) || !dateParts || !matched) return empty;
  if (!explicitYear && start.getTime() < now.getTime() - 86_400_000) {
    dateParts.year++;
    start = make(dateParts.year, dateParts.month, dateParts.day, Number(matched[4]), Number(matched[5]));
    if (!start) return empty;
  }
  const remainder = t.slice(matched.index + matched[0].length);
  const endTime = /^\s*(?:до|[-–—])\s*(\d{1,2}):(\d{2})/.exec(remainder);
  let end = endTime ? make(dateParts.year, dateParts.month, dateParts.day, Number(endTime[1]), Number(endTime[2])) : null;
  if (end && end.getTime() < start.getTime()) {
    const next = new Date(Date.UTC(dateParts.year, dateParts.month - 1, dateParts.day + 1));
    end = make(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), Number(endTime![1]), Number(endTime![2]));
  }
  return { startAt: start.toISOString(), endAt: end && end.getTime() > start.getTime() ? end.toISOString() : null };
}

/*
 * Шапка цитаты и пересылки: «От:», «Отправлено:», «Date:»… и строка ответа
 * «15.10.2026 10:32, Иван пишет:». Время в них — когда письмо отправили, а не
 * когда встреча. Было (жучок №209): обращение «просим подключиться» с цитатой
 * «Отправлено: 15.10.2026 10:32» предлагалось встречей на 15.10 10:32.
 *
 * Режем только блок шапки — он начинается разделителем пересылки или строкой
 * «От:/From:», дальше идут поля шапки. Одинокая «Дата: 25.10.2026 15:00» в самом
 * приглашении — это время встречи, её не трогаем.
 */
const QUOTE_SEPARATOR = /^[ \t>]*-{2,}\s*(original message|исходное сообщение|пересылаемое сообщение|forwarded message)\s*-{2,}\s*$/i;
const HEADER_START = /^[ \t>]*(?:от|from)[ \t]*:/i;
const HEADER_FIELD = /^[ \t>]*(?:от|отправлено|дата|кому|копия|тема|from|sent|date|to|cc|subject)[ \t]*:/i;
const REPLY_LINE = /(?:wrote|пишет|написал|написала)\s*:\s*$/i;

export function withoutQuoteHeaders(text: string): string {
  const out: string[] = [];
  let inHeader = false;
  for (const line of text.split('\n')) {
    if (QUOTE_SEPARATOR.test(line)) { inHeader = true; continue; }
    if (HEADER_START.test(line)) { inHeader = true; continue; }
    if (inHeader && HEADER_FIELD.test(line)) continue;
    inHeader = false;
    if (REPLY_LINE.test(line)) continue;
    out.push(line);
  }
  return out.join('\n');
}

/**
 * Разобрать письмо. `subject` попадает в название встречи, `sentAt` — опора для
 * дат без года. Возвращает null, если признаков встречи нет вовсе.
 */
export function parseMeetingFromEmail(input: {
  subject: string;
  text: string;
  sentAt?: string | null;
  timeZone?: string;
}): MeetingInfo | null {
  const text = (input.text ?? '').replace(/ /g, ' ');
  const links = extractLinks(text);
  // Цифры номера комнаты в URL не являются телефоном для подключения.
  const phoneText = text.replace(URL_RE, ' ');
  const found = detectPlatform([text, ...links].join('\n'));

  const hasMeetingWords = /встреч|совещан|конференц|созвон|приглашаем|подключит|meeting|invite/i.test(
    `${input.subject}\n${text}`
  );
  if (!found && !hasMeetingWords) return null;

  const platform = found?.platform ?? null;
  const now = input.sentAt ? new Date(input.sentAt) : new Date();
  const { startAt, endAt } = detectMeetingTime(
    withoutQuoteHeaders(text), Number.isNaN(now.getTime()) ? new Date() : now, input.timeZone,
  );
  const platformJoin = joinLinkFor(links, platform);

  const info: MeetingInfo = {
    platform,
    platformName: found?.name ?? null,
    // Первая попавшаяся ссылка — адрес подключения, только когда встреча
    // назначена на время: иначе это ссылка на статью рассылки или на карточку.
    joinUrl: platformJoin ?? (startAt ? links[0] ?? null : null),
    conferenceId: labelled(text, ['номер конференции', 'номер видеовстречи', 'conference id', 'meeting id', 'идентификатор'], '[\\d\\s-]{4,20}'),
    pin: labelled(text, ['пин-код', 'пин код', 'pin'], '[\\dA-Za-z]{3,12}'),
    password: labelled(text, ['пароль', 'password', 'код доступа', 'passcode'], '\\S{3,30}'),
    phone: labelled(phoneText, ['телефон', 'наберите', 'dial'], '[\\d\\s()+-]{7,25}')
      ?? /(?<!\d)(?:\+7|8)[\s(-]?\d{3}[\s)-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)/.exec(phoneText)?.[0] ?? null,
    startAt,
    endAt,
    title: input.subject?.trim() || null,
    links,
    fromIcs: false,
  };

  /*
   * Приглашение — это ссылка на площадку конференции, или время встречи при
   * словах о встрече, или номер конференции с ПИН-кодом для звонка.
   *
   * Было (жучок №123): хватало слова «встреча» и любой ссылки — в календарь
   * предлагались рассылки («…встреча с экспертами», ссылка на статью),
   * сообщения о багах («Перенесённая встреча не появляется…» со ссылкой на
   * карточку) и благодарности клиентов со ссылкой на сайт в подписи, все — с
   * «Укажите дату и время», потому что времени в них и не было.
   */
  // Слова о встрече или площадка здесь уже есть — без них разбор вернул null выше.
  const dialIn = Boolean(info.conferenceId && info.pin);
  const useful = platformJoin || info.startAt || dialIn;
  return useful ? normalize(info) : null;
}

/**
 * Уточнить встречу настоящим приглашением .ics. Время, название и место из
 * приглашения — источник правды: они заданы отправителем явно, а не угаданы
 * по тексту. Реквизиты подключения при этом оставляем из письма.
 */
export function mergeIcs(
  info: MeetingInfo | null,
  ics: { title: string; startAt: string; endAt: string | null; location: string | null; sourceTimeZone?: string | null },
): MeetingInfo {
  const base: MeetingInfo = info ?? {
    platform: null, platformName: null, joinUrl: null, conferenceId: null,
    pin: null, password: null, phone: null, startAt: null, endAt: null,
    title: null, links: [], fromIcs: false,
  };
  const platformFromIcs = ics.location ? detectPlatform(ics.location) : null;
  return {
    ...base,
    title: ics.title || base.title,
    startAt: ics.startAt,
    endAt: ics.endAt,
    platform: base.platform ?? platformFromIcs?.platform ?? null,
    platformName: base.platformName ?? platformFromIcs?.name ?? null,
    joinUrl: base.joinUrl ?? (ics.location && /^https?:/i.test(ics.location) ? ics.location : null),
    fromIcs: true,
    sourceTimeZone: ics.sourceTimeZone ?? null,
  };
}

/** Подчистить значения: лишние пробелы в номере, обрезанные хвосты. */
function normalize(info: MeetingInfo): MeetingInfo {
  return {
    ...info,
    conferenceId: info.conferenceId?.replace(/\s+/g, '') ?? null,
    phone: info.phone?.trim().replace(/\s{2,}/g, ' ') ?? null,
    password: info.password?.replace(/[.,;]+$/, '') ?? null,
  };
}
