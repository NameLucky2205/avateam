import { afterEach, describe, expect, it, vi } from 'vitest';
import { webhookBaseFor, webhookUrl } from './service.js';

afterEach(() => vi.unstubAllEnvs());

describe('адрес вебхука бота', () => {
  it('без TELEGRAM_WEBHOOK_BASE все каналы получают адрес приложения', () => {
    vi.stubEnv('TELEGRAM_WEBHOOK_BASE', '');
    expect(webhookBaseFor('telegram', 'https://erp.example')).toBe('https://erp.example');
    expect(webhookBaseFor('max', 'https://erp.example')).toBe('https://erp.example');
  });

  it('с TELEGRAM_WEBHOOK_BASE Telegram шлёт через ретранслятор, MAX и Wazzup — напрямую', () => {
    vi.stubEnv('TELEGRAM_WEBHOOK_BASE', 'https://relay.example/ ');
    expect(webhookUrl(webhookBaseFor('telegram', 'https://erp.example'), 4)).toBe('https://relay.example/api/inbound/bot/4');
    expect(webhookUrl(webhookBaseFor('max', 'https://erp.example'), 5)).toBe('https://erp.example/api/inbound/bot/5');
    expect(webhookUrl(webhookBaseFor('whatsapp', 'https://erp.example'), 6)).toBe('https://erp.example/api/inbound/bot/6');
  });
});
