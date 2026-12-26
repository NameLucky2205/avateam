// Подлинность вебхука GitLab (GitLab #162): signing token по Standard Webhooks
// и запасной простой X-Gitlab-Token. Базы не нужно — это чистая проверка.
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deliveryIdOf, parseSecretList, signingKey, verifyGitlabDelivery } from './signature.js';

const KEY = Buffer.from('0123456789abcdef0123456789abcdef');
const SIGNING = `whsec_${KEY.toString('base64')}`;
const NOW = 1_761_100_000;

function sign(id: string, ts: number, body: string, key = KEY): string {
  return `v1,${createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')}`;
}

const body = '{"object_kind":"push"}';
const headers = (extra: Record<string, string>) => ({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(NOW), ...extra });

describe('signingKey', () => {
  it('снимает префикс whsec_ и декодирует base64', () => {
    expect(signingKey(SIGNING).equals(KEY)).toBe(true);
  });
  it('без префикса тоже понимает (base64 целиком)', () => {
    expect(signingKey(KEY.toString('base64')).equals(KEY)).toBe(true);
  });
});

describe('parseSecretList', () => {
  it('несколько значений через пробел или запятую — для ротации', () => {
    expect(parseSecretList(' a, b  c ,')).toEqual(['a', 'b', 'c']);
    expect(parseSecretList(undefined)).toEqual([]);
  });
});

describe('verifyGitlabDelivery', () => {
  it('ни одного секрета — маршрут закрыт (503), а не открыт', () => {
    const v = verifyGitlabDelivery({ headers: {}, rawBody: body, signingSecrets: [], tokens: [], nowSec: NOW });
    expect(v).toEqual({ ok: false, status: 503, reason: 'not_configured' });
  });

  it('верная подпись проходит', () => {
    const h = headers({ 'webhook-signature': sign('msg_1', NOW, body) });
    expect(verifyGitlabDelivery({ headers: h, rawBody: body, signingSecrets: [SIGNING], tokens: [], nowSec: NOW }))
      .toEqual({ ok: true, method: 'signature' });
  });

  it('подпись — одна из нескольких через пробел; секрет — один из нескольких (ротация)', () => {
    const other = Buffer.from('ffffffffffffffffffffffffffffffff');
    const h = headers({ 'webhook-signature': `v1,AAAA ${sign('msg_1', NOW, body)}` });
    const v = verifyGitlabDelivery({
      headers: h, rawBody: body, signingSecrets: [`whsec_${other.toString('base64')}`, SIGNING], tokens: [], nowSec: NOW,
    });
    expect(v.ok).toBe(true);
  });

  it('подделанное тело или чужой ключ — 401', () => {
    const h = headers({ 'webhook-signature': sign('msg_1', NOW, body) });
    expect(verifyGitlabDelivery({ headers: h, rawBody: '{"object_kind":"pwn"}', signingSecrets: [SIGNING], tokens: [], nowSec: NOW }))
      .toMatchObject({ ok: false, status: 401 });
    const bad = headers({ 'webhook-signature': sign('msg_1', NOW, body, Buffer.from('x'.repeat(32))) });
    expect(verifyGitlabDelivery({ headers: bad, rawBody: body, signingSecrets: [SIGNING], tokens: [], nowSec: NOW }))
      .toMatchObject({ ok: false, status: 401 });
  });

  it('старая подпись (метка времени вне окна) — 401', () => {
    const old = NOW - 2 * 86_400;
    const h = { 'webhook-id': 'msg_1', 'webhook-timestamp': String(old), 'webhook-signature': sign('msg_1', old, body) };
    expect(verifyGitlabDelivery({ headers: h, rawBody: body, signingSecrets: [SIGNING], tokens: [], nowSec: NOW }))
      .toMatchObject({ ok: false, status: 401, reason: 'stale' });
  });

  it('настроена подпись — запрос без подписи не пускаем даже с верным токеном', () => {
    const h = { 'x-gitlab-token': 'tok' };
    expect(verifyGitlabDelivery({ headers: h, rawBody: body, signingSecrets: [SIGNING], tokens: ['tok'], nowSec: NOW }))
      .toMatchObject({ ok: false, status: 401, reason: 'signature_required' });
  });

  it('только токен: верный проходит, неверный и пустой — 401', () => {
    expect(verifyGitlabDelivery({ headers: { 'x-gitlab-token': 'tok' }, rawBody: body, signingSecrets: [], tokens: ['old', 'tok'], nowSec: NOW }))
      .toEqual({ ok: true, method: 'token' });
    expect(verifyGitlabDelivery({ headers: { 'x-gitlab-token': 'nope' }, rawBody: body, signingSecrets: [], tokens: ['tok'], nowSec: NOW }))
      .toMatchObject({ ok: false, status: 401 });
    expect(verifyGitlabDelivery({ headers: {}, rawBody: body, signingSecrets: [], tokens: ['tok'], nowSec: NOW }))
      .toMatchObject({ ok: false, status: 401 });
  });
});

describe('deliveryIdOf', () => {
  it('webhook-id главнее, затем Idempotency-Key, затем Event-UUID', () => {
    expect(deliveryIdOf({ 'webhook-id': 'a', 'idempotency-key': 'b', 'x-gitlab-event-uuid': 'c' }, body)).toBe('a');
    expect(deliveryIdOf({ 'idempotency-key': 'b', 'x-gitlab-event-uuid': 'c' }, body)).toBe('b');
    expect(deliveryIdOf({ 'x-gitlab-event-uuid': 'c' }, body)).toBe('c');
  });
  it('без заголовков — хеш тела: одинаковое тело даёт одинаковый ключ', () => {
    const a = deliveryIdOf({}, body);
    expect(a).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(deliveryIdOf({}, body)).toBe(a);
  });
  it('мусор в заголовке обрезается до разумной длины', () => {
    expect(deliveryIdOf({ 'webhook-id': 'x'.repeat(1000) }, body).length).toBeLessThanOrEqual(200);
  });
});
