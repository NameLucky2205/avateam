// Per-request locale context (AsyncLocalStorage), modeled on client-timezone.ts.
//
// Resolution precedence:
//   1. Validated X-Locale request header
//   2. Authenticated user preference (req.auth?.locale)
//   3. Opt-in Accept-Language header ONLY when AVATEAM_LOCALE_FROM_ACCEPT_LANGUAGE=1
//   4. defaultServerLocale() (AVATEAM_DEFAULT_LOCALE -> 'ru' in test -> 'en' in CE / 'ru' in EE)

import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { normalizeLocale, type Locale } from '@avateam/shared';
import { getEditionPlugin } from './edition/loader.js';

export const CLIENT_LOCALE_HEADER = 'x-locale';
const MAX_ACCEPT_LANGUAGE_LEN = 256;
const ISO_CURRENCY_RE = /^[A-Z]{3}$/;

const als = new AsyncLocalStorage<{ locale: Locale }>();

function readHeader(req: Request, name: string): string | undefined {
  if (typeof req.get === 'function') return req.get(name);
  const raw = req.headers?.[name.toLowerCase()];
  return Array.isArray(raw) ? raw[0] : raw;
}

/**
 * Parse HTTP Accept-Language header (RFC 9110) and pick the highest-q supported locale.
 * Preserves header order on equal quality values and ignores q<=0 or unsupported tags.
 */
function parseAcceptLanguage(raw: string | undefined): Locale | null {
  if (!raw) return null;
  const bounded = raw.slice(0, MAX_ACCEPT_LANGUAGE_LEN);
  let bestLocale: Locale | null = null;
  let bestQ = -1;

  for (const part of bounded.split(',')) {
    const segments = part.split(';').map((s) => s.trim()).filter(Boolean);
    const tag = segments[0];
    if (!tag) continue;
    const locale = normalizeLocale(tag);
    if (!locale) continue;

    let q = 1;
    let validQ = true;
    for (let i = 1; i < segments.length; i += 1) {
      const param = segments[i]!;
      const match = /^q\s*=\s*([0-9]+(?:\.[0-9]+)?)$/i.exec(param);
      if (match) {
        const parsed = Number(match[1]);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
          validQ = false;
        } else {
          q = parsed;
        }
        break;
      }
    }
    if (!validQ || q <= 0) continue;
    if (q > bestQ) {
      bestQ = q;
      bestLocale = locale;
    }
  }

  return bestLocale;
}

/**
 * Resolve server-wide default locale:
 *   1. Explicit AVATEAM_DEFAULT_LOCALE env ('ru' | 'en')
 *   2. NODE_ENV === 'test' -> 'ru' (keeps existing test suite deterministic)
 *   3. Active edition === 'community' -> 'en', otherwise 'ru'
 */
export function defaultServerLocale(): Locale {
  const fromEnv = normalizeLocale(process.env.AVATEAM_DEFAULT_LOCALE);
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === 'test') return 'ru';
  return getEditionPlugin().edition === 'community' ? 'en' : 'ru';
}

/**
 * Resolve default 3-letter ISO currency:
 *   1. Explicit AVATEAM_DEFAULT_CURRENCY env (3 uppercase ASCII letters, e.g. EUR)
 *   2. Locale-derived fallback: 'en' -> 'USD', 'ru' -> 'RUB'
 */
export function defaultServerCurrency(locale?: Locale): string {
  const explicit = (process.env.AVATEAM_DEFAULT_CURRENCY ?? '').trim().toUpperCase();
  if (ISO_CURRENCY_RE.test(explicit)) return explicit;
  const resolved = locale ?? defaultServerLocale();
  return resolved === 'en' ? 'USD' : 'RUB';
}

/** Resolve active locale for an incoming Express request following the precedence rules. */
export function resolveRequestLocale(req: Request): Locale {
  const fromHeader = normalizeLocale(readHeader(req, CLIENT_LOCALE_HEADER));
  if (fromHeader) return fromHeader;

  const fromAuth = normalizeLocale(req.auth?.locale);
  if (fromAuth) return fromAuth;

  if (process.env.AVATEAM_LOCALE_FROM_ACCEPT_LANGUAGE === '1') {
    const fromAccept = parseAcceptLanguage(readHeader(req, 'accept-language'));
    if (fromAccept) return fromAccept;
  }

  return defaultServerLocale();
}

/** Express middleware that binds the resolved request locale into AsyncLocalStorage. */
export function clientLocaleMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const locale = resolveRequestLocale(req);
  als.run({ locale }, next);
}

/** Return the active locale for the current request, or defaultServerLocale() outside a request. */
export function requestLocale(): Locale {
  return als.getStore()?.locale ?? defaultServerLocale();
}

/** Execute a callback with an explicit request locale bound in AsyncLocalStorage. */
export function runWithLocale<T>(locale: Locale, fn: () => T): T {
  return als.run({ locale }, fn);
}
