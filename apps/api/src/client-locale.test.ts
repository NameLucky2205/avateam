import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import {
  CLIENT_LOCALE_HEADER,
  clientLocaleMiddleware,
  defaultServerCurrency,
  defaultServerLocale,
  requestLocale,
  resolveRequestLocale,
  runWithLocale,
} from './client-locale.js';
import { createCommunityPlugin } from './edition/community.js';
import { setEditionPluginForTest } from './edition/loader.js';
import type { EditionPlugin } from './edition/contract.js';
import type { Locale } from '@avateam/shared';

function makeReq(opts: {
  xLocale?: string;
  acceptLanguage?: string;
  authLocale?: Locale | null;
} = {}): Request {
  const headers: Record<string, string | undefined> = {
    [CLIENT_LOCALE_HEADER]: opts.xLocale,
    'accept-language': opts.acceptLanguage,
  };
  return {
    get: (name: string) => headers[name.toLowerCase()],
    headers,
    ...(opts.authLocale !== undefined
      ? {
        auth: {
          sessionId: 1,
          accountId: 1,
          userId: 1,
          login: 'user',
          name: 'User',
          role: 'member',
          isStaff: true,
          locale: opts.authLocale,
        },
      }
      : {}),
  } as unknown as Request;
}

function runMiddleware(req: Request): Locale {
  let seen: Locale = 'ru';
  clientLocaleMiddleware(req, {} as Response, () => {
    seen = requestLocale();
  });
  return seen;
}

describe('client-locale ALS & precedence', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    setEditionPluginForTest(null);
  });

  describe('defaultServerLocale', () => {
    it('returns ru by default under NODE_ENV=test', () => {
      vi.stubEnv('AVATEAM_DEFAULT_LOCALE', '');
      vi.stubEnv('NODE_ENV', 'test');
      setEditionPluginForTest(createCommunityPlugin());
      expect(defaultServerLocale()).toBe('ru');
    });

    it('honors explicit AVATEAM_DEFAULT_LOCALE even under NODE_ENV=test', () => {
      vi.stubEnv('AVATEAM_DEFAULT_LOCALE', 'en-US');
      vi.stubEnv('NODE_ENV', 'test');
      expect(defaultServerLocale()).toBe('en');

      vi.stubEnv('AVATEAM_DEFAULT_LOCALE', 'ru_RU');
      expect(defaultServerLocale()).toBe('ru');
    });

    it('defaults to en in community edition and ru in enterprise edition outside test env', () => {
      vi.stubEnv('AVATEAM_DEFAULT_LOCALE', '');
      vi.stubEnv('NODE_ENV', 'production');

      setEditionPluginForTest(createCommunityPlugin());
      expect(defaultServerLocale()).toBe('en');

      const enterprisePlugin: EditionPlugin = { ...createCommunityPlugin(), edition: 'enterprise' };
      setEditionPluginForTest(enterprisePlugin);
      expect(defaultServerLocale()).toBe('ru');
    });

    it('ignores invalid AVATEAM_DEFAULT_LOCALE and falls back cleanly', () => {
      vi.stubEnv('AVATEAM_DEFAULT_LOCALE', 'fr-FR');
      vi.stubEnv('NODE_ENV', 'production');
      setEditionPluginForTest(createCommunityPlugin());
      expect(defaultServerLocale()).toBe('en');
    });
  });

  describe('defaultServerCurrency', () => {
    it('derives RUB for ru and USD for en when AVATEAM_DEFAULT_CURRENCY is unset', () => {
      vi.stubEnv('AVATEAM_DEFAULT_CURRENCY', '');
      expect(defaultServerCurrency('ru')).toBe('RUB');
      expect(defaultServerCurrency('en')).toBe('USD');

      vi.stubEnv('AVATEAM_DEFAULT_LOCALE', 'en');
      expect(defaultServerCurrency()).toBe('USD');
      vi.stubEnv('AVATEAM_DEFAULT_LOCALE', 'ru');
      expect(defaultServerCurrency()).toBe('RUB');
    });

    it('honors valid 3-letter ISO AVATEAM_DEFAULT_CURRENCY and rejects malformed values', () => {
      vi.stubEnv('AVATEAM_DEFAULT_CURRENCY', ' eur ');
      expect(defaultServerCurrency('ru')).toBe('EUR');
      expect(defaultServerCurrency('en')).toBe('EUR');

      vi.stubEnv('AVATEAM_DEFAULT_CURRENCY', 'EURO');
      expect(defaultServerCurrency('en')).toBe('USD');

      vi.stubEnv('AVATEAM_DEFAULT_CURRENCY', '123');
      expect(defaultServerCurrency('ru')).toBe('RUB');
    });
  });

  describe('request precedence & middleware', () => {
    it('prioritizes X-Locale over req.auth.locale, Accept-Language, and server default', () => {
      vi.stubEnv('AVATEAM_LOCALE_FROM_ACCEPT_LANGUAGE', '1');
      vi.stubEnv('AVATEAM_DEFAULT_LOCALE', 'ru');

      expect(runMiddleware(makeReq({
        xLocale: 'en-GB',
        authLocale: 'ru',
        acceptLanguage: 'ru-RU,ru;q=0.9',
      }))).toBe('en');

      expect(runMiddleware(makeReq({
        xLocale: 'ru',
        authLocale: 'en',
        acceptLanguage: 'en-US,en;q=0.9',
      }))).toBe('ru');
    });

    it('falls back from invalid X-Locale to req.auth.locale', () => {
      expect(runMiddleware(makeReq({
        xLocale: 'de-DE',
        authLocale: 'en',
      }))).toBe('en');
    });

    it('ignores Accept-Language unless AVATEAM_LOCALE_FROM_ACCEPT_LANGUAGE=1', () => {
      vi.stubEnv('AVATEAM_LOCALE_FROM_ACCEPT_LANGUAGE', '');
      vi.stubEnv('AVATEAM_DEFAULT_LOCALE', 'ru');
      expect(runMiddleware(makeReq({ acceptLanguage: 'en-US,en;q=0.9' }))).toBe('ru');

      vi.stubEnv('AVATEAM_LOCALE_FROM_ACCEPT_LANGUAGE', '1');
      expect(runMiddleware(makeReq({ acceptLanguage: 'en-US,en;q=0.9,ru;q=0.8' }))).toBe('en');
    });

    it('selects highest quality supported tag from Accept-Language when opt-in enabled', () => {
      vi.stubEnv('AVATEAM_LOCALE_FROM_ACCEPT_LANGUAGE', '1');
      vi.stubEnv('AVATEAM_DEFAULT_LOCALE', 'ru');

      expect(resolveRequestLocale(makeReq({ acceptLanguage: 'fr-FR,de;q=0.9,ru;q=0.5,en-US;q=0.8' }))).toBe('en');
      expect(resolveRequestLocale(makeReq({ acceptLanguage: 'en;q=0, ru;q=0.4' }))).toBe('ru');
      expect(resolveRequestLocale(makeReq({ acceptLanguage: 'ja-JP,zh;q=0.8' }))).toBe('ru');
    });

    it('propagates locale across async boundaries with runWithLocale and restores outside', async () => {
      expect(requestLocale()).toBe('ru');
      const seen = await runWithLocale('en', async () => {
        await Promise.resolve();
        return requestLocale();
      });
      expect(seen).toBe('en');
      expect(requestLocale()).toBe('ru');
    });
  });
});
