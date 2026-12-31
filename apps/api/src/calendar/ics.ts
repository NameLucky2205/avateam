// Read-only подписка на публичный/защищённый iCalendar-файл по URL (webcal/https).
// GET .ics → парсинг VEVENT → фильтр по окну. Опциональная Basic-аутентификация
// (username/password из config). RRULE не разворачивается.

import type { CalendarProvider, ProviderEvent } from './provider.js';
import { overlapsWindow } from './external-projection.js';
import { parseVEvents } from './ical.js';
import { decryptSecret } from '../security/crypto.js';
import { safeOutboundFetch } from '../security/outbound-http.js';

const REQUEST_TIMEOUT_MS = 15_000;

interface IcsConfig {
  url: string;
  username: string;
  password: string;
}

function str(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Креды ICS-подписки из config (url обязателен; webcal:// нормализуется в https://). */
export function readIcsConfig(config: Record<string, unknown>): IcsConfig | null {
  let url = str(config.url);
  if (!url) return null;
  if (url.startsWith('webcal://')) url = 'https://' + url.slice('webcal://'.length);
  // password хранится зашифрованным (enc:v1:…); легаси-плейнтекст проходит как есть.
  // Расшифровываем в момент использования — прямо перед опциональным Basic-Auth.
  return { url, username: str(config.username), password: decryptSecret(str(config.password)) };
}

export class IcsCalendarProvider implements CalendarProvider {
  constructor(private readonly cfg: IcsConfig) {}

  async fetchEvents(from: Date, to: Date): Promise<ProviderEvent[]> {
    const headers: Record<string, string> = {};
    if (this.cfg.username || this.cfg.password) {
      headers.Authorization =
        'Basic ' + Buffer.from(`${this.cfg.username}:${this.cfg.password}`).toString('base64');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let text: string;
    try {
      const res = await safeOutboundFetch(this.cfg.url, {
        headers, signal: controller.signal, maxResponseBytes: 5 * 1024 * 1024,
      });
      if (!res.ok) throw Object.assign(new Error(`ICS GET ${res.status}`), { status: 502 });
      text = await res.text();
    } finally {
      clearTimeout(timer);
    }

    const events: ProviderEvent[] = [];
    let synthetic = 1;
    for (const ev of parseVEvents(text)) {
      if (!overlapsWindow(ev, from, to)) continue;
      events.push({
        id: -synthetic++,
        title: ev.title,
        startAt: ev.startAt,
        endAt: ev.endAt,
        allDay: ev.allDay,
        location: ev.location,
        externalId: ev.externalId,
      });
    }
    events.sort((a, b) => a.startAt.localeCompare(b.startAt));
    return events;
  }
}
