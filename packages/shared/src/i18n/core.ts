// Leaf i18n core engine — ZERO internal imports to prevent circular-import TDZ.
// Russian source strings serve as identity keys (ru = fast-path passthrough);
// English (or future) catalogs are registered explicitly via registerLocaleCatalog().

export type Locale = 'ru' | 'en';
export const SUPPORTED_LOCALES = ['ru', 'en'] as const;

export type TranslationParams = Readonly<
  Record<string, string | number | boolean | null | undefined>
>;

const CONTEXT_SEP = '\u0004';
const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

let defaultLocale: Locale = 'ru';
let localeProvider: (() => Locale) | null = null;

// Prototype-safe Map storage per non-default locale.
const catalogs = new Map<Exclude<Locale, 'ru'>, Map<string, string>>();

/** Validate and normalize raw locale string ('en', 'en-US', 'ru_RU' -> 'en' | 'ru'). */
export function normalizeLocale(raw: unknown): Locale | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === 'en' || trimmed.startsWith('en-') || trimmed.startsWith('en_')) return 'en';
  if (trimmed === 'ru' || trimmed.startsWith('ru-') || trimmed.startsWith('ru_')) return 'ru';
  return null;
}

/** Set process-wide fallback locale when no provider is registered (default: 'ru'). */
export function setDefaultLocale(locale: Locale): void {
  defaultLocale = locale;
}

/** Return the process-wide fallback locale. */
export function getDefaultLocale(): Locale {
  return defaultLocale;
}

/**
 * Register a dynamic active-locale provider:
 * - Web: `() => currentLocale.value` (Vue 3 tracks `.value` synchronously for reactivity)
 * - API: `() => requestLocale()` (AsyncLocalStorage per-request locale)
 */
export function setLocaleProvider(fn: (() => Locale) | null): void {
  localeProvider = fn;
}

/** Resolve currently active locale. */
export function getLocale(): Locale {
  return localeProvider ? localeProvider() : defaultLocale;
}

/** Register (or replace) a translation catalog for a non-source locale. */
export function registerLocaleCatalog(
  locale: Exclude<Locale, 'ru'>,
  entries: Readonly<Record<string, string>>,
): void {
  const map = new Map<string, string>();
  for (const key of Object.keys(entries)) {
    const val = entries[key];
    if (typeof val === 'string') map.set(key, val);
  }
  catalogs.set(locale, map);
}

/** Merge additional entries into a locale catalog (returns a new immutable Map internally). */
export function mergeLocaleCatalog(
  locale: Exclude<Locale, 'ru'>,
  entries: Readonly<Record<string, string>>,
): void {
  const next = new Map(catalogs.get(locale) ?? []);
  for (const key of Object.keys(entries)) {
    const val = entries[key];
    if (typeof val === 'string') next.set(key, val);
  }
  catalogs.set(locale, next);
}

/** True if the catalog for `locale` is available ('ru' is always available). */
export function hasLocaleCatalog(locale: Locale): boolean {
  if (locale === 'ru') return true;
  const map = catalogs.get(locale);
  return map !== undefined && map.size > 0;
}

/** Single-pass prototype-safe `{param}` interpolation. */
export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(PLACEHOLDER_RE, (match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, key)) return match;
    const val = params[key];
    return val == null ? '' : String(val);
  });
}

function lookup(key: string, fallback: string, locale: Locale): string {
  if (locale === 'ru') return fallback;
  const map = catalogs.get(locale);
  if (!map) return fallback;
  return map.get(key) ?? fallback;
}

/** Translate a Russian source string into the active (or overridden) locale. */
export function t(
  source: string,
  params?: TranslationParams,
  localeOverride?: Locale,
): string {
  const locale = localeOverride ?? getLocale();
  const template = lookup(source, source, locale);
  return interpolate(template, params);
}

/** Translate with disambiguation context for homonyms (`context\u0004source`). */
export function tc(
  context: string,
  source: string,
  params?: TranslationParams,
  localeOverride?: Locale,
): string {
  const locale = localeOverride ?? getLocale();
  if (locale === 'ru') return interpolate(source, params);
  const ctxKey = `${context}${CONTEXT_SEP}${source}`;
  const map = catalogs.get(locale);
  const template = map?.get(ctxKey) ?? map?.get(source) ?? source;
  return interpolate(template, params);
}

/**
 * Locale-aware plural selection:
 * - `ru`: 3 Slavic forms `[one, few, many]` (1 задача, 2 задачи, 5 задач, 1.5 дня)
 * - `en`: 2 English forms `[one, other]` (1 task, 2 tasks, 0 tasks, 1.5 days)
 */
export function tp(
  n: number,
  ruForms: readonly [string, string, string],
  enForms: readonly [string, string],
  localeOverride?: Locale,
): string {
  const locale = localeOverride ?? getLocale();
  if (locale === 'en') {
    if (!Number.isFinite(n)) return enForms[1];
    return Math.abs(n) === 1 ? enForms[0] : enForms[1];
  }
  const [one, few, many] = ruForms;
  if (!Number.isFinite(n)) return many;
  const abs = Math.abs(n);
  if (!Number.isInteger(abs)) return few;
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 14) return many;
  const mod10 = abs % 10;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

/**
 * Compile-time extraction marker for module-level static string tables.
 * Identity at runtime; call sites pass the value through `t(val)`.
 */
export function i18n<S extends string>(source: S): S {
  return source;
}
