// Подлинность доставки вебхука GitLab (GitLab #162).
//
// Два способа, которые GitLab умеет сам:
//   * signing token — HMAC-SHA256 по Standard Webhooks: подписывается строка
//     `{webhook-id}.{webhook-timestamp}.{сырое тело}`, ключ — base64 после
//     префикса `whsec_`, заголовок `webhook-signature: v1,<base64> [v1,<base64>…]`;
//   * secret token — простой `X-Gitlab-Token`, запасной путь.
//
// Правила (docs/agent/security.md): без единого секрета — 503, а не «пускаем
// всех»; сравнение за постоянное время; настроена подпись — запрос без неё не
// принимается, даже с верным простым токеном (иначе подпись ничего не даёт).
// Секретов может быть несколько — так их меняют без простоя: новый добавили,
// GitLab перенастроили, старый убрали.
import { createHash, createHmac } from 'node:crypto';
import { safeEqual } from '../security/inbound-guard.js';

/** Подпись старше суток — отказ. Точный повтор и так отсекает журнал по webhook-id. */
export const SIGNATURE_MAX_AGE_SEC = 86_400;
const MAX_DELIVERY_ID = 200;

export type HeaderBag = Record<string, string | string[] | undefined>;

export type VerifyResult =
  | { ok: true; method: 'signature' | 'token' }
  | { ok: false; status: 401 | 503; reason: 'not_configured' | 'signature_required' | 'bad_signature' | 'stale' | 'bad_token' };

export interface VerifyInput {
  headers: HeaderBag;
  rawBody: string | Buffer;
  /** Signing token(ы) в виде `whsec_…`. */
  signingSecrets: readonly string[];
  /** Простые секреты X-Gitlab-Token. */
  tokens: readonly string[];
  nowSec?: number;
}

function header(headers: HeaderBag, name: string): string {
  const v = headers[name] ?? headers[name.toLowerCase()];
  const one = Array.isArray(v) ? v[0] : v;
  return (one ?? '').trim();
}

/** Ключ HMAC из signing token: без префикса `whsec_`, base64. */
export function signingKey(secret: string): Buffer {
  const raw = secret.trim().replace(/^whsec_/, '');
  return Buffer.from(raw, 'base64');
}

/** Список секретов из настройки: через пробел или запятую — для ротации. */
export function parseSecretList(value: string | null | undefined): string[] {
  return String(value ?? '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

function expectedSignature(key: Buffer, id: string, ts: string, body: string | Buffer): string {
  const mac = createHmac('sha256', key);
  mac.update(`${id}.${ts}.`);
  mac.update(body);
  return mac.digest('base64');
}

function checkSignature(input: VerifyInput, nowSec: number): VerifyResult {
  const id = header(input.headers, 'webhook-id');
  const ts = header(input.headers, 'webhook-timestamp');
  const given = header(input.headers, 'webhook-signature')
    .split(/\s+/)
    .filter((s) => s.startsWith('v1,'))
    .map((s) => s.slice(3));
  if (!id || !/^\d{1,12}$/.test(ts) || !given.length) return { ok: false, status: 401, reason: 'bad_signature' };
  if (Math.abs(nowSec - Number(ts)) > SIGNATURE_MAX_AGE_SEC) return { ok: false, status: 401, reason: 'stale' };
  for (const secret of input.signingSecrets) {
    const want = expectedSignature(signingKey(secret), id, ts, input.rawBody);
    // Перебираем все пары до конца: ранний выход по первому совпадению не
    // выдаёт ничего, что не видно и так (число подписей в заголовке).
    if (given.some((g) => safeEqual(g, want))) return { ok: true, method: 'signature' };
  }
  return { ok: false, status: 401, reason: 'bad_signature' };
}

/** Проверка доставки: подпись, если настроена; иначе простой токен; ничего нет — 503. */
export function verifyGitlabDelivery(input: VerifyInput): VerifyResult {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  if (!input.signingSecrets.length && !input.tokens.length) {
    return { ok: false, status: 503, reason: 'not_configured' };
  }
  if (input.signingSecrets.length) {
    if (!header(input.headers, 'webhook-signature')) return { ok: false, status: 401, reason: 'signature_required' };
    return checkSignature(input, nowSec);
  }
  const got = header(input.headers, 'x-gitlab-token');
  if (got && input.tokens.some((t) => safeEqual(got, t))) return { ok: true, method: 'token' };
  return { ok: false, status: 401, reason: 'bad_token' };
}

/**
 * Ключ доставки для журнала. webhook-id и Idempotency-Key одинаковы у всех
 * повторов одной доставки; X-Gitlab-Event-UUID — запасной; без заголовков —
 * хеш тела (одно и то же тело — одно событие).
 */
export function deliveryIdOf(headers: HeaderBag, rawBody: string | Buffer): string {
  const id = header(headers, 'webhook-id') || header(headers, 'idempotency-key') || header(headers, 'x-gitlab-event-uuid');
  if (id) return id.slice(0, MAX_DELIVERY_ID);
  return `sha256:${createHash('sha256').update(rawBody).digest('hex')}`;
}
