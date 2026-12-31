import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';

const blocked = new BlockList();
function allowPrivateForTests(): boolean {
  return process.env.NODE_ENV === 'test' && process.env.AVATEAM_TEST_ALLOW_PRIVATE_HTTP === '1';
}
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10],
  ['ff00::', 8], ['2001:db8::', 32],
] as const) blocked.addSubnet(network, prefix, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) {
    if (address.toLowerCase().startsWith('::ffff:')) return false;
    // Глобальная unicast-область. Остальные IPv6-адреса служебные/локальные.
    if (!blocked.check(address, 'ipv6') && /^[23]/i.test(address)) return true;
  }
  return false;
}

export function parsePublicHttpUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Некорректный URL получателя'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Разрешены только HTTP(S)-адреса без учётных данных');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname) && !isPublicAddress(hostname) && !allowPrivateForTests()) {
    throw new Error('Локальные и частные адреса запрещены');
  }
  return url;
}

export interface AssertPublicHostOpts {
  /** Разрешить 127.0.0.1 / ::1 в тестах с локальным мок-сервером, если не задано AVATEAM_TEST_ALLOW_PRIVATE_HTTP=0. */
  allowTestLoopback?: boolean;
  /** Разрешить фиктивные RFC 2606 / .test.local домены в офлайн-тестах, если не задано AVATEAM_TEST_ALLOW_PRIVATE_HTTP=0. */
  allowSyntheticTestDomain?: boolean;
}

/**
 * Проверяет, что хост (IP или доменное имя) разрешается исключительно в публичные IP.
 * Используется перед сохранением и сетевым подключением пользовательских SMTP/IMAP-серверов (SSRF-защита).
 */
export async function assertPublicHost(rawHost: string, opts?: AssertPublicHostOpts): Promise<void> {
  const host = rawHost.trim().replace(/^\[|\]$/g, '');
  if (!host) throw Object.assign(new Error('Не указан адрес сервера'), { status: 400 });
  if (allowPrivateForTests()) return;
  const inPermissiveTest = process.env.NODE_ENV === 'test' && process.env.AVATEAM_TEST_ALLOW_PRIVATE_HTTP !== '0';
  if (isIP(host)) {
    if (inPermissiveTest && opts?.allowTestLoopback && (host === '127.0.0.1' || host === '::1')) return;
    if (!isPublicAddress(host)) {
      throw Object.assign(new Error('Локальные и частные адреса запрещены'), { status: 400 });
    }
    return;
  }
  const lower = host.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    throw Object.assign(new Error('Локальные и частные адреса запрещены'), { status: 400 });
  }
  if (inPermissiveTest && opts?.allowSyntheticTestDomain && /\.(test|invalid|test\.local)$/.test(lower)) {
    return;
  }
  let addresses;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw Object.assign(new Error('Не удалось разрешить адрес сервера'), { status: 400 });
  }
  if (!addresses.length || addresses.some((entry) => !isPublicAddress(entry.address))) {
    throw Object.assign(new Error('Адрес сервера не является публичным'), { status: 400 });
  }
}

/** DNS проверяется непосредственно перед соединением; выбранный IP закрепляется
 * в lookup HTTP-клиента, поэтому повторный DNS-ответ не меняет адрес запроса.
 * Redirects не выполняются. */
export async function safeOutboundFetch(
  raw: string,
  options: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; maxResponseBytes?: number; allowPrivate?: boolean }
): Promise<{ status: number; ok: boolean; text(): Promise<string> }> {
  // allowPrivate: вызывающий уже проверил адрес своей политикой (реестр
  // провайдеров ИИ: allowlist и стартовая запись из окружения). IP всё равно
  // закрепляется, редиректы не выполняются.
  const url = options.allowPrivate ? parseHttpUrlAny(raw) : parsePublicHttpUrl(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  const testPrivate = allowPrivateForTests();
  if (!addresses.length || (!testPrivate && !options.allowPrivate && addresses.some((entry) => !isPublicAddress(entry.address)))) {
    throw new Error('Адрес получателя не является публичным');
  }
  const chosen = addresses[0]!;
  const request = url.protocol === 'https:' ? https.request : http.request;
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: options.method ?? 'GET', headers: options.headers, signal: options.signal,
      agent: false,
      // Без family Node 24 запрашивает все адреса и ожидает массив в lookup.
      family: chosen.family,
      lookup: (_hostname, _opts, callback) => callback(null, chosen.address, chosen.family),
    }, async (res) => {
      try {
        const chunks: Buffer[] = [];
        const limit = options.maxResponseBytes ?? 32_000;
        let bytes = 0;
        for await (const chunk of res) {
          const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += data.length;
          if (bytes > limit) {
            res.destroy();
            throw new Error('Ответ внешнего сервера превышает допустимый размер');
          }
          chunks.push(data);
        }
        const status = res.statusCode ?? 0;
        const response = Buffer.concat(chunks).toString('utf8');
        resolve({ status, ok: status >= 200 && status < 300, text: async () => response });
      } catch (err) { reject(err); }
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

/** Разбор HTTP(S)-адреса без запрета частных адресов: только для allowPrivate. */
function parseHttpUrlAny(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Некорректный URL получателя'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Разрешены только HTTP(S)-адреса без учётных данных');
  }
  return url;
}
