import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { rootCertificates } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Корень Минцифры — только для запросов к MAX.
 *
 * Было: platform-api2.max.ru отдаёт цепочку «Russian Trusted Sub CA» →
 * «Russian Trusted Root CA» (Минцифры), Node этому корню не доверяет, и любой
 * запрос к MAX с боевого падал UNABLE_TO_GET_ISSUER_CERT_LOCALLY. Стало: корень
 * лежит в репозитории, и им пользуется только клиент MAX — Telegram и Wazzup
 * ходят с обычным набором Node.
 *
 * Здесь три вещи: файл в репозитории — тот самый корень (отпечаток закреплён);
 * им подписана цепочка, которую MAX отдавал 12.10.2026; запросы MAX получают
 * расширенный набор корней, а Telegram и Wazzup — нет.
 */
const ROOT_SHA256 = 'D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31';

const https = vi.hoisted(() => ({ calls: [] as Array<{ url: string; options: Record<string, unknown> }> }));
vi.mock('node:https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:https')>();
  // Поддельный request: запоминает, с чем его позвали, и отвечает 200 от «MAX».
  const request = vi.fn((url: URL, options: Record<string, unknown>, onResponse: (res: Readable) => void) => {
    https.calls.push({ url: String(url), options });
    const res = Object.assign(Readable.from([Buffer.from('{"user_id":77,"first_name":"Поддержка"}')]), { statusCode: 200, complete: true });
    return Object.assign(new EventEmitter(), { end: () => { setImmediate(() => onResponse(res)); } });
  });
  return { ...actual, request };
});

const { MAX_TRUSTED_CA, RUSSIAN_TRUSTED_ROOT_CA } = await import('./max-tls.js');
const { botApi } = await import('./bot-api.js');

const pemBlocks = (pem: string): string[] => pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];

describe('корень Минцифры в репозитории', () => {
  const root = new X509Certificate(RUSSIAN_TRUSTED_ROOT_CA);

  it('тот самый корень: отпечаток SHA-256 закреплён, самоподписан, удостоверяющий центр', () => {
    expect(root.fingerprint256).toBe(ROOT_SHA256);
    expect(root.subject).toContain('CN=Russian Trusted Root CA');
    expect(root.issuer).toBe(root.subject);
    expect(root.ca).toBe(true);
    expect(root.verify(root.publicKey)).toBe(true);
    // Истечёт 27.02.2032 — тест скажет об этом раньше, чем перестанет работать MAX.
    expect(new Date(root.validTo).getTime()).toBeGreaterThan(Date.now());
  });

  it('им подписан промежуточный, который отдаёт platform-api2.max.ru, а тем — сертификат *.max.ru', () => {
    const chain = readFileSync(new URL('./certs/platform-api2.max.ru.chain-2026-10-12.pem', import.meta.url), 'utf8');
    const [leaf, sub] = pemBlocks(chain).map((pem) => new X509Certificate(pem));
    expect(sub?.subject).toContain('CN=Russian Trusted Sub CA');
    expect(sub?.checkIssued(root)).toBe(true);
    expect(sub?.verify(root.publicKey)).toBe(true);
    expect(leaf?.checkIssued(sub!)).toBe(true);
    expect(leaf?.verify(sub!.publicKey)).toBe(true);
    expect(leaf?.checkHost('platform-api2.max.ru')).toBe('*.max.ru');
  });

  it('набор корней MAX — весь стандартный набор Node плюс корень Минцифры', () => {
    expect(MAX_TRUSTED_CA).toHaveLength(rootCertificates.length + 1);
    expect(MAX_TRUSTED_CA).toEqual(expect.arrayContaining([...rootCertificates, RUSSIAN_TRUSTED_ROOT_CA]));
    // В стандартном наборе Node этого корня нет — иначе вся затея была бы не нужна.
    expect(rootCertificates.some((pem) => new X509Certificate(pem).fingerprint256 === ROOT_SHA256)).toBe(false);
  });
});

describe('кому достаётся расширенный набор корней', () => {
  const saved = { max: process.env.MAX_BASE_URL, tg: process.env.TELEGRAM_API_BASE, wz: process.env.WAZZUP_API_BASE };
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));

  beforeEach(() => {
    https.calls.length = 0;
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
    process.env.MAX_BASE_URL = 'https://platform-api2.max.test';
    process.env.TELEGRAM_API_BASE = 'https://api.telegram.test';
    process.env.WAZZUP_API_BASE = 'https://api.wazzup.test';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [key, value] of [['MAX_BASE_URL', saved.max], ['TELEGRAM_API_BASE', saved.tg], ['WAZZUP_API_BASE', saved.wz]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it('MAX ходит своим агентом: стандартные корни плюс корень Минцифры', async () => {
    await expect(botApi.max.me('MAXTOKEN')).resolves.toMatchObject({ externalId: '77', title: 'Поддержка' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(https.calls).toHaveLength(1);
    const { url, options } = https.calls[0]!;
    expect(url).toBe('https://platform-api2.max.test/me');
    expect(options).toMatchObject({ method: 'GET', headers: { Authorization: 'MAXTOKEN' } });
    const agent = options.agent as { options: { ca?: unknown } };
    expect(agent.options.ca).toEqual([...MAX_TRUSTED_CA]);
  });

  it('Telegram и Wazzup — обычный fetch без своих корней', async () => {
    fetchMock.mockImplementation(async () => new Response('{"ok":true,"result":{"id":5,"username":"b","first_name":"Б"}}', { status: 200 }));
    await botApi.telegram.me('123:TG');
    fetchMock.mockImplementation(async () => new Response('[{"channelId":"c1","transport":"whatsapp","plainId":"79990000001"}]', { status: 200 }));
    await botApi.whatsapp.me('k'.repeat(32));

    expect(https.calls).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect(Object.keys(init ?? {})).not.toEqual(expect.arrayContaining(['agent']));
      expect(Object.keys(init ?? {})).not.toEqual(expect.arrayContaining(['dispatcher']));
    }
  });
});

/**
 * Живая проверка с машины разработчика: MAX_TLS_LIVE=1 npx vitest run
 * src/channels/bots/max-tls.test.ts. Без токена MAX обязан ответить HTTP 401,
 * а не оборвать соединение на проверке сертификата. В CI не идёт: сеть наружу.
 */
describe.skipIf(!process.env.MAX_TLS_LIVE)('живой MAX (по запросу)', () => {
  it('без токена — отказ MAX по токену, а не ошибка TLS', async () => {
    vi.doUnmock('node:https');
    vi.resetModules();
    delete process.env.MAX_BASE_URL;
    const live = await import('./bot-api.js');
    await expect(live.botApi.max.me('')).rejects.toThrow('MAX не принял токен бота');
  }, 30000);
});
