// Реальный CalDAV-провайдер (read-only). Тянет события календаря за окно через
// REPORT calendar-query (RFC 4791) с time-range фильтром, парсит iCalendar из
// ответа multistatus и маппит VEVENT → ProviderEvent.
//
// Креды берутся из config подключения: { url, username, password }. URL — путь к
// коллекции календаря (например, Nextcloud:
// https://host/remote.php/dav/calendars/<user>/<calendar>/; Яндекс:
// https://caldav.yandex.ru/calendars/<login>/events-default/). Аутентификация —
// HTTP Basic. RRULE-разворачивание не поддержано (вернётся мастер-экземпляр).

import type { CalendarProvider, ProviderEvent } from './provider.js';
import { overlapsWindow } from './external-projection.js';
import { parseVEvents } from './ical.js';
import { decryptSecret } from '../security/crypto.js';
import { safeOutboundFetch } from '../security/outbound-http.js';

const REQUEST_TIMEOUT_MS = 15_000;

interface CalDavConfig {
  url: string;
  username: string;
  password: string;
}

/** Безопасно читает строку из config. */
function str(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Извлекает CalDAV-креды из config подключения (или null, если url пуст). */
export function readCalDavConfig(config: Record<string, unknown>): CalDavConfig | null {
  const url = str(config.url);
  if (!url) return null;
  // password хранится зашифрованным (enc:v1:…); легаси-плейнтекст проходит как есть.
  // Расшифровываем в момент использования — прямо перед Basic-Auth в fetchEvents.
  return { url, username: str(config.username), password: decryptSecret(str(config.password)) };
}

/** Формат времени CalDAV time-range: YYYYMMDDTHHMMSSZ (UTC). */
function toCalDavTime(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Декодирует XML-сущности в извлечённом calendar-data. */
function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#13;/g, '\r')
    .replace(/&#10;/g, '\n')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Вытаскивает блоки <calendar-data> из multistatus-ответа (с любым namespace-
 * префиксом, напр. <C:calendar-data> / <cal:calendar-data>).
 */
function extractCalendarData(xml: string): string[] {
  const re = /<[a-z0-9]*:?calendar-data[^>]*>([\s\S]*?)<\/[a-z0-9]*:?calendar-data>/gi;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    if (m[1]) out.push(decodeXmlEntities(m[1]));
  }
  return out;
}

export class CalDavCalendarProvider implements CalendarProvider {
  constructor(private readonly cfg: CalDavConfig) {}

  async fetchEvents(from: Date, to: Date): Promise<ProviderEvent[]> {
    const body =
      `<?xml version="1.0" encoding="utf-8" ?>\n` +
      `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">\n` +
      `  <d:prop><c:calendar-data/></d:prop>\n` +
      `  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">\n` +
      `    <c:time-range start="${toCalDavTime(from)}" end="${toCalDavTime(to)}"/>\n` +
      `  </c:comp-filter></c:comp-filter></c:filter>\n` +
      `</c:calendar-query>`;

    const auth = 'Basic ' + Buffer.from(`${this.cfg.username}:${this.cfg.password}`).toString('base64');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let xml: string;
    try {
      const res = await safeOutboundFetch(this.cfg.url, {
        method: 'REPORT',
        headers: {
          Authorization: auth,
          Depth: '1',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body,
        signal: controller.signal,
        maxResponseBytes: 5 * 1024 * 1024,
      });
      if (!res.ok) {
        throw Object.assign(new Error(`CalDAV REPORT ${res.status}`), { status: 502 });
      }
      xml = await res.text();
    } finally {
      clearTimeout(timer);
    }

    const events: ProviderEvent[] = [];
    let synthetic = 1;
    for (const ical of extractCalendarData(xml)) {
      for (const ev of parseVEvents(ical)) {
        // Доп. фильтр окна на клиенте (сервер мог вернуть шире), включая пересекающие окно события.
        if (!overlapsWindow(ev, from, to)) continue;
        events.push({
          id: -synthetic++, // CalDAV-события не кэшируются: синтетический отрицательный id
          title: ev.title,
          startAt: ev.startAt,
          endAt: ev.endAt,
          allDay: ev.allDay,
          location: ev.location,
          externalId: ev.externalId,
        });
      }
    }
    events.sort((a, b) => a.startAt.localeCompare(b.startAt));
    return events;
  }
}
