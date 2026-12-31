import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isPublicAddress } from '../security/outbound-http.js';

// Проверка адреса провайдера ИИ перед сохранением и перед каждым запросом (#784).
//
// Адрес вводит администратор, поэтому действуют те же правила, что у вебхуков:
// частные и локальные адреса запрещены (SSRF). Исключений два:
//  - allowlist AI_PROVIDER_ALLOWLIST в окружении сервера — туда администратор
//    сервера вносит локальный туннель к модели, например http://127.0.0.1:18090/v1;
//  - стартовая запись, перенесённая из AI_* окружения: её адрес задавал сам
//    администратор сервера, и внутренний шлюз Pantheon может располагаться на частном адресе (RFC 1918).

export class ProviderUrlError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ProviderUrlError';
  }
}

interface AllowEntry {
  host: string;
  port: string | null;
}

function defaultPort(protocol: string): string {
  return protocol === 'https:' ? '443' : '80';
}

/** Записи allowlist: URL, host или host:port через запятую или пробел. */
export function providerAllowlist(raw = process.env.AI_PROVIDER_ALLOWLIST ?? ''): AllowEntry[] {
  const entries: AllowEntry[] = [];
  for (const item of raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)) {
    try {
      if (/^https?:\/\//i.test(item)) {
        const u = new URL(item);
        entries.push({ host: u.hostname.replace(/^\[|\]$/g, '').toLowerCase(), port: u.port || defaultPort(u.protocol) });
        continue;
      }
      const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(item);
      if (m?.[1]) entries.push({ host: m[1].toLowerCase(), port: m[2] ?? null });
    } catch {
      // Нечитаемая запись allowlist ничего не разрешает.
    }
  }
  return entries;
}

export function isAllowlisted(url: URL, entries = providerAllowlist()): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = url.port || defaultPort(url.protocol);
  return entries.some((e) => e.host === host && (e.port === null || e.port === port));
}

function parseHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderUrlError('Некорректный адрес провайдера');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new ProviderUrlError('Разрешены только HTTP(S)-адреса без учётных данных');
  }
  return url;
}

/**
 * Бросает ProviderUrlError, если адрес ведёт во внутреннюю сеть и не разрешён.
 * trustedPrivate — запись перенесена из окружения сервера.
 * Возвращает `{ allowPrivate }`, который передаётся в транспорт `safeOutboundFetch`,
 * чтобы публичные хосты повторно проверялись на том же закреплённом IP (защита от DNS rebinding).
 */
export async function assertProviderUrlAllowed(
  raw: string,
  opts: { trustedPrivate?: boolean } = {},
): Promise<{ allowPrivate: boolean }> {
  const url = parseHttpUrl(raw);
  if (opts.trustedPrivate || isAllowlisted(url)) return { allowPrivate: true };
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const lower = host.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    throw new ProviderUrlError('Локальные и частные адреса запрещены. Добавьте адрес в AI_PROVIDER_ALLOWLIST на сервере.');
  }
  if (isIP(host)) {
    if (!isPublicAddress(host)) {
      throw new ProviderUrlError('Локальные и частные адреса запрещены. Добавьте адрес в AI_PROVIDER_ALLOWLIST на сервере.');
    }
    return { allowPrivate: false };
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new ProviderUrlError('Не удалось разрешить адрес провайдера');
  }
  if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) {
    throw new ProviderUrlError('Адрес провайдера ведёт во внутреннюю сеть. Добавьте его в AI_PROVIDER_ALLOWLIST на сервере.');
  }
  return { allowPrivate: false };
}
