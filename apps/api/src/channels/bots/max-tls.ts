import { readFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { Agent, request as httpsRequest } from 'node:https';
import { rootCertificates } from 'node:tls';

/**
 * Корень Минцифры — только для запросов к MAX.
 *
 * Было: platform-api2.max.ru отдаёт цепочку «Russian Trusted Sub CA» →
 * «Russian Trusted Root CA» (Минцифры). Node доверяет только набору Mozilla, где
 * этого корня нет, и любой запрос к MAX с боевого падал
 * UNABLE_TO_GET_ISSUER_CERT_LOCALLY: боты MAX не подключались и не отвечали.
 *
 * Стало: у клиента MAX свой https-агент — набор Node плюс корень Минцифры.
 * Глобально (NODE_EXTRA_CA_CERTS, tls.setDefaultCACertificates) корень не
 * добавляем: ему стали бы доверять и Telegram, и Wazzup, и почта, а выпускать
 * сертификаты этот центр может на любые домены.
 *
 * Откуда файл: https://gu-st.ru/content/Other/doc/russian_trusted_root_ca.cer
 * (Госуслуги) 12.10.2026, тот же DER отдаёт online.sberbank.ru, и им подписан
 * промежуточный, который отдаёт MAX (openssl verify). Отпечаток SHA-256
 * закреплён в max-tls.test.ts; файл сертификата публичный, не секрет.
 */
export const RUSSIAN_TRUSTED_ROOT_CA: string =
  readFileSync(new URL('./certs/russian-trusted-root-ca.pem', import.meta.url), 'utf8');

/** Корни, которым доверяет клиент MAX: стандартный набор Node и корень Минцифры. */
export const MAX_TRUSTED_CA: readonly string[] = Object.freeze([...rootCertificates, RUSSIAN_TRUSTED_ROOT_CA]);

// Опция ca заменяет набор Node целиком — поэтому в ней и стандартные корни.
const maxAgent = new Agent({ ca: [...MAX_TRUSTED_CA], keepAlive: true });

/** Ответ платформы как есть: код и тело текстом. */
export interface RawAnswer { status: number; text: string }

/** Как сходить в сеть: fetch (Telegram, Wazzup) или свой транспорт (MAX). */
export type Transport = (url: string, init: RequestInit, signal: AbortSignal) => Promise<RawAnswer>;

/** Прочитать ответ целиком; оборванный на середине — ошибка, а не обрезанный JSON. */
function readAnswer(res: IncomingMessage, resolve: (a: RawAnswer) => void, reject: (e: Error) => void): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
  res.on('error', reject);
  res.on('close', () => {
    if (!res.complete) reject(Object.assign(new Error('ответ оборван'), { code: 'ECONNRESET' }));
  });
}

/**
 * Запрос к MAX. https — через агент с корнем Минцифры; http бывает только в
 * тестах (MAX_BASE_URL на локальный сервер). Таймаут — signal вызывающего:
 * обрывает и соединение, и чтение тела. Редиректы не выполняются (fetch их
 * выполнял): ответ 3xx вызывающий считает ошибкой.
 */
export const maxTransport: Transport = (url, init, signal) => new Promise<RawAnswer>((resolve, reject) => {
  const target = new URL(url);
  const body = typeof init.body === 'string' ? init.body : undefined;
  const headers = {
    ...(init.headers as Record<string, string> | undefined),
    ...(body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(body)) }),
  };
  const options = { method: init.method ?? 'GET', headers, signal };
  const onResponse = (res: IncomingMessage): void => readAnswer(res, resolve, reject);
  const req = target.protocol === 'https:'
    ? httpsRequest(target, { ...options, agent: maxAgent }, onResponse)
    : httpRequest(target, options, onResponse);
  req.on('error', reject);
  req.end(body);
});
