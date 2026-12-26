import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Токен бота не должен попадать в журнал. Сбой разбора адреса или заголовка
 * кладёт в текст ошибки сам адрес (`/bot<токен>/…`) или заголовок
 * (`Authorization: <токен>`), поэтому проверяем всё, что модуль отдал журналу,
 * вместе с текстом и стеком ошибок.
 */
const logged: unknown[] = [];
vi.mock('../../logger.js', () => ({
  log: () => ({ warn: (...args: unknown[]) => logged.push(args), info: () => undefined, error: () => undefined }),
}));
const { botApi, BotApiError } = await import('./bot-api.js');

const dump = (value: unknown): string =>
  JSON.stringify(value, (_key, x: unknown) => (x instanceof Error ? { message: x.message, stack: x.stack, cause: String(x.cause) } : x));

const saved = { tg: process.env.TELEGRAM_API_BASE, max: process.env.MAX_BASE_URL };
afterEach(() => {
  logged.length = 0;
  for (const [key, value] of [['TELEGRAM_API_BASE', saved.tg], ['MAX_BASE_URL', saved.max]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

describe('журнал Bot API', () => {
  it('Telegram: сбой разбора адреса с токеном внутри — в журнале только вид ошибки', async () => {
    process.env.TELEGRAM_API_BASE = 'http://[не адрес';
    await expect(botApi.telegram.me('123456:SECRET-TOKEN-VALUE')).rejects.toThrow(BotApiError);
    expect(logged.length).toBeGreaterThan(0);
    expect(dump(logged)).not.toContain('SECRET-TOKEN-VALUE');
  });

  it('MAX: токен с переводом строки ломает заголовок — токена в журнале нет', async () => {
    process.env.MAX_BASE_URL = 'http://127.0.0.1:9';
    await expect(botApi.max.me('SECRET-MAX\nTOKEN-VALUE')).rejects.toThrow(BotApiError);
    expect(logged.length).toBeGreaterThan(0);
    expect(dump(logged)).not.toContain('SECRET-MAX');
  });
});
