import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channelStatuses } from './status.js';

const saved = { tg: process.env.TELEGRAM_BOT_TOKEN, max: process.env.MAX_BOT_TOKEN };
beforeEach(() => { delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.MAX_BOT_TOKEN; });
afterEach(() => {
  vi.unstubAllEnvs();
  if (saved.tg === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = saved.tg;
  if (saved.max === undefined) delete process.env.MAX_BOT_TOKEN; else process.env.MAX_BOT_TOKEN = saved.max;
});

describe('Ростелеком в списке каналов', () => {
  beforeEach(() => {
    vi.stubEnv('ROSTELECOM_CLIENT_ID', '');
    vi.stubEnv('ROSTELECOM_SIGNING_KEY', '');
    vi.stubEnv('ROSTELECOM_DOMAIN', '');
  });

  it('не показывает телефон подключённым без настроек АТС', () => {
    expect(channelStatuses().find((s) => s.channel === 'phone')).toMatchObject({
      configured: false,
      canSend: false,
      state: 'disconnected',
      inboundPath: '/api/inbound/phone/rostelecom',
      envVars: ['ROSTELECOM_CLIENT_ID', 'ROSTELECOM_SIGNING_KEY', 'ROSTELECOM_DOMAIN'],
    });
  });

  it('требует и ключ подписи, и домен, а настроенный приём не обещает исходящих звонков', () => {
    vi.stubEnv('ROSTELECOM_CLIENT_ID', 'test-client');
    vi.stubEnv('ROSTELECOM_SIGNING_KEY', 'test-signing-key');
    expect(channelStatuses().find((s) => s.channel === 'phone')?.configured).toBe(false);
    vi.stubEnv('ROSTELECOM_DOMAIN', 'example.rt.ru');
    expect(channelStatuses().find((s) => s.channel === 'phone')).toMatchObject({
      configured: true, canSend: false, hint: '', state: 'connected',
    });
  });
});

describe('channelStatuses', () => {
  it('передаёт сводку проверки ящиков только для почты, отдельно от входящих', () => {
    const mailSync = { failed: 1, stale: 1, unchecked: 0, latestSuccessAt: '2026-11-23T09:00:00.000Z' };
    const statuses = channelStatuses({
      email: { points: 3, errors: ['Ошибка приёма'], mailSync }, telegram: { points: 2, mailSync },
    });
    expect(statuses.find((s) => s.channel === 'email')).toMatchObject({
      state: 'error', points: 3, lastInboundAt: null, mailSync,
    });
    expect(statuses.find((s) => s.channel === 'telegram')).not.toHaveProperty('mailSync');
  });

  it('подключённый бот из настроек делает канал подключённым и без переменной окружения', () => {
    const byKey = Object.fromEntries(channelStatuses({ telegram: { points: 2 } }).map((s) => [s.channel, s]));
    expect(byKey.telegram).toMatchObject({ configured: true, canSend: true, hint: '', bots: 2, points: 2, state: 'connected' });
    expect(byKey.max).toMatchObject({ configured: false, bots: 0, points: 0, state: 'disconnected' });
    expect(byKey.max?.hint).toContain('Настройки → Каналы');
  });

  it('без ботов и без токена канал честно не подключён', () => {
    const telegram = channelStatuses().find((s) => s.channel === 'telegram');
    expect(telegram).toMatchObject({ configured: false, canSend: false, bots: 0, state: 'disconnected', lastInboundAt: null, lastError: '' });
  });

  it('ошибка у подключённого канала видна как состояние «ошибка» с её текстом', () => {
    const telegram = channelStatuses({ telegram: { points: 1, errors: ['Telegram не отвечает. Повторите попытку через минуту.'] } })
      .find((s) => s.channel === 'telegram');
    expect(telegram).toMatchObject({ state: 'error', configured: true, lastError: 'Telegram не отвечает. Повторите попытку через минуту.' });
  });

  it('ошибка у неподключённого канала не прячет, что он не подключён', () => {
    const max = channelStatuses({ max: { points: 0, errors: ['MAX не принял токен бота.'] } }).find((s) => s.channel === 'max');
    expect(max).toMatchObject({ state: 'disconnected', lastError: 'MAX не принял токен бота.' });
  });

  it('последнее входящее событие проходит в ответ как есть', () => {
    const phone = channelStatuses({ phone: { lastInboundAt: '2026-11-23T08:07:00.000Z' } }).find((s) => s.channel === 'phone');
    expect(phone?.lastInboundAt).toBe('2026-11-23T08:07:00.000Z');
  });
});
