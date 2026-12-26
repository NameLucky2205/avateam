// Pure Node ESM locale & currency resolver for DB seed scripts (zero TS build dependency).

const ISO_CURRENCY_RE = /^[A-Z]{3}$/;

/**
 * Normalize a raw locale string ('en', 'EN', 'en-US', 'en_GB', 'ru', 'ru-RU')
 * to `'en' | 'ru'`, or `null` if empty/unsupported.
 */
export function normalizeSeedLocale(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === 'en' || trimmed.startsWith('en-') || trimmed.startsWith('en_')) return 'en';
  if (trimmed === 'ru' || trimmed.startsWith('ru-') || trimmed.startsWith('ru_')) return 'ru';
  return null;
}

/**
 * Resolve seed locale:
 * 1. Explicit `AVATEAM_DEFAULT_LOCALE` (`en` / `ru`, including `en-US`, `ru-RU`, case-insensitive).
 * 2. Else `'en'` when `AVATEAM_EDITION === 'community'`.
 * 3. Else `'ru'` (preserves local dev & existing CI test DBs).
 */
export function resolveSeedLocale(env = process.env) {
  const explicit = normalizeSeedLocale(env?.AVATEAM_DEFAULT_LOCALE);
  if (explicit) return explicit;
  const edition = typeof env?.AVATEAM_EDITION === 'string'
    ? env.AVATEAM_EDITION.trim().toLowerCase()
    : '';
  if (edition === 'community') return 'en';
  return 'ru';
}

/**
 * Resolve seed currency:
 * 1. Explicit 3-letter ISO `AVATEAM_DEFAULT_CURRENCY` (e.g. `USD`, `EUR`, `RUB`).
 * 2. Else `'USD'` for `'en'`, `'RUB'` for `'ru'`.
 */
export function resolveSeedCurrency(locale, env = process.env) {
  const resolvedLocale = locale ?? resolveSeedLocale(env);
  const raw = typeof env?.AVATEAM_DEFAULT_CURRENCY === 'string'
    ? env.AVATEAM_DEFAULT_CURRENCY.trim().toUpperCase()
    : '';
  if (ISO_CURRENCY_RE.test(raw)) return raw;
  return resolvedLocale === 'en' ? 'USD' : 'RUB';
}

/** Pick Russian or English value based on resolved seed locale. */
export function pickL(locale, ru, en) {
  return locale === 'en' ? en : ru;
}
