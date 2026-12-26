// Календарь Outlook / Microsoft 365 через Microsoft Graph.
//
// Переиспользует то же приложение Azure, что и почта (MS_MAIL_CLIENT_ID/SECRET) —
// владельцу не нужно регистрировать второе. Токены (access/refresh/expiry/email)
// лежат в calendar_accounts.config зашифрованными, по образцу google.ts.
//
// Чтение событий: GET /me/calendarView?startDateTime=..&endDateTime=.. — Graph сам
// разворачивает повторяющиеся серии в отдельные вхождения за окно.

import { encryptSecret, decryptSecret } from '../security/crypto.js';
import { fetchWithTimeout } from '../http/fetch-timeout.js';
import type { CalendarProvider, ProviderEvent } from './provider.js';
import { t as tr } from '@avateam/shared';

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';
const TOKEN_URL = process.env.MS_MAIL_TOKEN_URL
  || 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const EXPIRY_MARGIN_MS = 120_000; // обновляем токен за 2 минуты до истечения
const MAX_EVENTS = 500;           // предохранитель на объём выборки за окно
// Предел ожидания Microsoft — как у Google: зависший Graph иначе держал бы
// показ календаря и соединение пула до ~5 минут.
const REQUEST_TIMEOUT_MS = 15_000;

/** Приложение Azure для календаря — то же, что для почты. */
export function outlookAppConfigured(): boolean {
  return Boolean(process.env.MS_MAIL_CLIENT_ID);
}

interface OutlookConfig {
  accessToken: string;
  refreshToken: string;
  expiry: string;   // ISO
  email: string;
}

function str(raw: unknown): string {
  return typeof raw === 'string' ? raw : '';
}

/** Креды Outlook из config подключения (или null, если нет refresh_token). */
export function readOutlookConfig(config: Record<string, unknown>): OutlookConfig | null {
  const refreshToken = decryptSecret(str(config.refreshToken));
  if (!refreshToken) return null;
  return {
    accessToken: decryptSecret(str(config.accessToken)),
    refreshToken,
    expiry: str(config.expiry),
    email: str(config.email),
  };
}

/** Собрать config для сохранения в calendar_accounts (секреты шифруются). */
export function outlookConfigToStore(t: {
  accessToken: string; refreshToken: string; expiry: string; email: string;
}): Record<string, unknown> {
  return {
    accessToken: encryptSecret(t.accessToken),
    refreshToken: encryptSecret(t.refreshToken),
    expiry: t.expiry,
    email: t.email,
  };
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

/** Обновить access_token по refresh_token. */
async function refreshAccessToken(refreshToken: string): Promise<{ accessToken: string; expiry: string; refreshToken?: string }> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: process.env.MS_MAIL_CLIENT_ID ?? '',
    scope: 'https://graph.microsoft.com/Calendars.Read offline_access openid email',
  });
  if (process.env.MS_MAIL_CLIENT_SECRET) body.set('client_secret', process.env.MS_MAIL_CLIENT_SECRET);
  const r = await fetchWithTimeout(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  }, { timeoutMs: REQUEST_TIMEOUT_MS, what: 'Microsoft: обновление токена' });
  if (!r.ok) throw new Error(tr('Microsoft: обновление токена не удалось (HTTP {v0})', { v0: r.status }));
  const t = (await r.json()) as TokenResponse;
  if (!t.access_token) throw new Error('Microsoft: пустой access_token при обновлении');
  return {
    accessToken: t.access_token,
    expiry: new Date(Date.now() + (t.expires_in ?? 3600) * 1000).toISOString(),
    ...(t.refresh_token ? { refreshToken: t.refresh_token } : {}),
  };
}

interface GraphEvent {
  id?: string;
  subject?: string;
  isAllDay?: boolean;
  start?: { dateTime?: string; timeZone?: string };
  end?: { dateTime?: string; timeZone?: string };
  location?: { displayName?: string };
}

/** Graph отдаёт время без зоны («2026-08-01T09:00:00.0000000») + отдельным полем timeZone.
 *  Мы просим ответ сразу в UTC (заголовок Prefer), поэтому достаточно добавить Z. */
function toIso(dt: string | undefined, allDay = false): string | null {
  if (!dt) return null;
  // Graph сохраняет дату all-day независимо от Prefer outlook.timezone.
  // Её нельзя трактовать как момент и сдвигать на предыдущие местные сутки.
  if (allDay) {
    const date = /^(\d{4}-\d{2}-\d{2})T/.exec(dt)?.[1];
    if (!date) return null;
    const container = new Date(`${date}T00:00:00.000Z`);
    return Number.isNaN(container.getTime()) || container.toISOString().slice(0, 10) !== date
      ? null : container.toISOString();
  }
  const clean = dt.replace(/\.\d+$/, '');
  const iso = /[Zz]|[+-]\d{2}:\d{2}$/.test(clean) ? clean : `${clean}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export class OutlookCalendarProvider implements CalendarProvider {
  constructor(
    private readonly accountId: number,
    private readonly cfg: OutlookConfig,
    /** Сохранение обновлённых токенов обратно в config подключения. */
    private readonly persist: (accountId: number, patch: Record<string, unknown>) => Promise<void>,
  ) {}

  /** Свежий access_token (обновляет и сохраняет при необходимости). */
  private async token(): Promise<string> {
    const exp = this.cfg.expiry ? new Date(this.cfg.expiry).getTime() : 0;
    if (this.cfg.accessToken && exp - Date.now() > EXPIRY_MARGIN_MS) return this.cfg.accessToken;
    const fresh = await refreshAccessToken(this.cfg.refreshToken);
    await this.persist(this.accountId, {
      accessToken: encryptSecret(fresh.accessToken),
      expiry: fresh.expiry,
      ...(fresh.refreshToken ? { refreshToken: encryptSecret(fresh.refreshToken) } : {}),
    });
    return fresh.accessToken;
  }

  async fetchEvents(from: Date, to: Date): Promise<ProviderEvent[]> {
    const accessToken = await this.token();
    const url = new URL(`${GRAPH_BASE}/me/calendarView`);
    url.searchParams.set('startDateTime', from.toISOString());
    url.searchParams.set('endDateTime', to.toISOString());
    url.searchParams.set('$select', 'id,subject,start,end,isAllDay,location');
    url.searchParams.set('$orderby', 'start/dateTime');
    url.searchParams.set('$top', String(MAX_EVENTS));
    const r = await fetchWithTimeout(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        // просим Graph отдавать время в UTC, чтобы не разбирать таймзоны вручную
        Prefer: 'outlook.timezone="UTC"',
      },
    }, { timeoutMs: REQUEST_TIMEOUT_MS, what: 'Microsoft Graph (календарь)' });
    if (!r.ok) throw new Error(`Microsoft Graph: HTTP ${r.status}`);
    const json = (await r.json()) as { value?: GraphEvent[]; '@odata.nextLink'?: string };
    if (json['@odata.nextLink']) {
      throw Object.assign(new Error('Microsoft Calendar вернул неполное окно событий'), { code: 'CALENDAR_INCOMPLETE' });
    }
    const out: ProviderEvent[] = [];
    for (const [i, ev] of (json.value ?? []).entries()) {
      const startAt = toIso(ev.start?.dateTime, ev.isAllDay === true);
      if (!startAt) continue;
      out.push({
        // отрицательный синтетический id — как у прочих внешних провайдеров без кэша
        id: -(i + 1),
        title: ev.subject?.trim() || '(без названия)',
        startAt,
        endAt: toIso(ev.end?.dateTime, ev.isAllDay === true),
        allDay: ev.isAllDay === true,
        location: ev.location?.displayName?.trim() || null,
        externalId: ev.id ?? null,
      });
    }
    return out;
  }
}
