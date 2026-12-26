// Срок действия API-ключей MCP (№60679, решение владельца 16.10.2026).
//
// Чистые функции срока и проверка ключа с подменённой базой: просроченный
// ключ не пускается, причина отличима от «неверного ключа», а отметка
// last_used_at у него не ставится. Отказ 401 по HTTP на живой базе — в
// test/mcp-key-expiry.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';

const mocks = vi.hoisted(() => ({ bypassQuery: vi.fn() }));
vi.mock('../db.js', () => ({ bypassQuery: mocks.bypassQuery, pool: { query: vi.fn() } }));
vi.mock('../mcp/access-gate.js', () => ({ effectiveKeyTools: async () => ['get_record'] }));

import {
  DEFAULT_KEY_TTL_DAYS, MAX_KEY_TTL_DAYS, isKeyExpired, keyExpiryState, resolveKeyExpiry,
  shouldWarnKeyExpiry, formatKeyDate, ttlOf, keyTtlSchema,
} from '../mcp/key-expiry.js';
import { authenticateApiKey, KEY_EXPIRED_MESSAGE } from '../mcp/auth.js';
import { keyExpiryText } from '../mcp/key-expiry-notify.js';

const DAY = 86_400_000;
const NOW = new Date('2026-10-16T09:00:00.000Z');
const TZ = 'Europe/Moscow';

describe('срок при выдаче', () => {
  it('без выбора — 90 дней', () => {
    expect(DEFAULT_KEY_TTL_DAYS).toBe(90);
    expect(resolveKeyExpiry({}, NOW, TZ).getTime()).toBe(NOW.getTime() + 90 * DAY);
  });

  it('выбранные 30/180/365 дней отсчитываются от сейчас', () => {
    for (const days of [30, 180, 365]) {
      expect(resolveKeyExpiry({ days }, NOW, TZ).getTime()).toBe(NOW.getTime() + days * DAY);
    }
  });

  it('бессрочного и сверхдолгого ключа нет: 0, дробь и больше года — 400', () => {
    for (const days of [0, -5, 1.5, MAX_KEY_TTL_DAYS + 1, 10_000]) {
      expect(() => resolveKeyExpiry({ days }, NOW, TZ)).toThrow(expect.objectContaining({ status: 400 }));
    }
  });

  it('дата — до конца этого дня в поясе организации', () => {
    const at = resolveKeyExpiry({ until: '2027-01-15' }, NOW, TZ);
    // 23:59:59 по Москве = 20:59:59 UTC
    expect(at.toISOString()).toBe('2027-01-15T20:59:59.000Z');
  });

  it('прошедшая дата, мусор и дата дальше года — 400', () => {
    expect(() => resolveKeyExpiry({ until: '2026-10-15' }, NOW, TZ)).toThrow(/прошла/);
    expect(() => resolveKeyExpiry({ until: '15.01.2027' }, NOW, TZ)).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => resolveKeyExpiry({ until: '2028-01-01' }, NOW, TZ)).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('дни и дата одновременно — отказ, а не молчаливый выбор одного', () => {
    expect(() => resolveKeyExpiry({ days: 30, until: '2027-01-15' }, NOW, TZ)).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('тело запроса разбирается в вход расчёта', () => {
    expect(ttlOf(keyTtlSchema.parse({ ttlDays: 30 }))).toEqual({ days: 30 });
    expect(ttlOf(keyTtlSchema.parse({ expiresOn: '2027-01-15' }))).toEqual({ until: '2027-01-15' });
    expect(ttlOf(keyTtlSchema.parse({}))).toEqual({});
    expect(keyTtlSchema.safeParse({ ttlDays: 400 }).success).toBe(false);
  });
});

describe('проверка срока', () => {
  it('ключ истёк ровно в момент expires_at и позже', () => {
    expect(isKeyExpired(new Date(NOW.getTime() + 1000), NOW)).toBe(false);
    expect(isKeyExpired(NOW, NOW)).toBe(true);
    expect(isKeyExpired('2026-10-01T00:00:00.000Z', NOW)).toBe(true);
  });

  it('битая дата считается истёкшей — не пускаем на всякий случай', () => {
    expect(isKeyExpired('не дата', NOW)).toBe(true);
  });

  it('состояние для списка: ≤14 дней — истекает, прошло — истёк', () => {
    expect(keyExpiryState(new Date(NOW.getTime() + 30 * DAY), NOW)).toBe('active');
    expect(keyExpiryState(new Date(NOW.getTime() + 14 * DAY), NOW)).toBe('expiring');
    expect(keyExpiryState(new Date(NOW.getTime() + DAY), NOW)).toBe('expiring');
    expect(keyExpiryState(new Date(NOW.getTime() - DAY), NOW)).toBe('expired');
  });

  it('предупреждение — за 7 дней, один раз и не по истёкшему', () => {
    const in7 = new Date(NOW.getTime() + 7 * DAY);
    const in8 = new Date(NOW.getTime() + 8 * DAY);
    expect(shouldWarnKeyExpiry(in7, null, NOW)).toBe(true);
    expect(shouldWarnKeyExpiry(in8, null, NOW)).toBe(false);
    expect(shouldWarnKeyExpiry(in7, NOW, NOW)).toBe(false);
    expect(shouldWarnKeyExpiry(new Date(NOW.getTime() - DAY), null, NOW)).toBe(false);
  });

  it('дата в уведомлении — с годом', () => {
    const date = formatKeyDate(new Date('2027-01-15T20:59:59.000Z'), TZ);
    expect(date).toBe('15.01.2027');
    expect(keyExpiryText('Claude', 'Агент Claude', date)).toContain('15.01.2027');
  });
});

describe('аутентификация по ключу', () => {
  const req = { headers: { authorization: 'Bearer mcp_test' } } as unknown as Request;
  const row = (expiresAt: Date) => ({
    rows: [{ id: 5, accountId: 1, userId: 81, expiresAt, role: 'admin', status: 'active', isStaff: true }],
  });

  beforeEach(() => {
    mocks.bypassQuery.mockReset();
  });

  it('просроченный ключ отклоняется с причиной expired и без отметки использования', async () => {
    mocks.bypassQuery.mockResolvedValueOnce(row(new Date(NOW.getTime() - DAY)));
    const res = await authenticateApiKey(req, NOW);
    expect(res).toMatchObject({ ok: false, reason: 'expired' });
    expect(mocks.bypassQuery).toHaveBeenCalledTimes(1); // UPDATE last_used_at не было
    expect(KEY_EXPIRED_MESSAGE).toBe('Срок действия ключа истёк');
  });

  it('живой ключ пускается и отмечается использованным', async () => {
    mocks.bypassQuery.mockResolvedValueOnce(row(new Date(NOW.getTime() + DAY))).mockResolvedValueOnce({ rows: [] });
    const res = await authenticateApiKey(req, NOW);
    expect(res).toMatchObject({ ok: true, auth: { accountId: 1, viewer: { userId: 81, role: 'admin' } } });
    expect(String(mocks.bypassQuery.mock.calls[1]![0])).toContain('last_used_at');
  });

  it('неизвестный ключ — invalid, без ключа — missing', async () => {
    mocks.bypassQuery.mockResolvedValueOnce({ rows: [] });
    expect(await authenticateApiKey(req, NOW)).toEqual({ ok: false, reason: 'invalid' });
    expect(await authenticateApiKey({ headers: {} } as unknown as Request, NOW)).toEqual({ ok: false, reason: 'missing' });
  });
});
