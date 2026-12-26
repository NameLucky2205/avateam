import { readonly, ref } from 'vue';
import {
  SUPPORTED_LOCALES,
  compareLocaleStrings,
  defaultCurrency,
  formatDate,
  formatMoney,
  formatNumber,
  getLocale,
  hasLocaleCatalog,
  i18n,
  intlLocale,
  normalizeLocale,
  pluralRu,
  pluralize,
  registerLocaleCatalog,
  setCurrencyProvider,
  setDefaultCurrency,
  setDefaultLocale,
  setLocaleProvider,
  t,
  tc,
  tp,
  type FormatDateOptions,
  type FormatMoneyOptions,
  type Locale,
  type TranslationParams,
} from '@avateam/shared';

export const LOCALE_STORAGE_KEY = 'avateam.locale';
export const LOCALE_CHANGED_EVENT = 'avateam:locale-changed';
const TOKEN_STORAGE_KEY = 'avateam.token';

function isTestEnv(): boolean {
  const env = import.meta.env as Record<string, unknown> | undefined;
  return env?.MODE === 'test' || Boolean(env?.VITEST);
}

function readStoredLocale(): Locale | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return normalizeLocale(localStorage.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeStoredLocale(locale: Locale | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (locale === null) localStorage.removeItem(LOCALE_STORAGE_KEY);
    else localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Private browsing or storage quota exceeded — keep in-memory locale.
  }
}

function readMetaDefaultLocale(): Locale | null {
  if (typeof document === 'undefined') return null;
  const content = document.querySelector('meta[name="avateam-default-locale"]')?.getAttribute('content');
  return normalizeLocale(content);
}

function readEnvDefaultLocale(): Locale | null {
  const env = import.meta.env as Record<string, unknown> | undefined;
  return normalizeLocale(env?.VITE_DEFAULT_LOCALE);
}

function syncDocumentLang(locale: Locale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}

function dispatchLocaleChanged(locale: Locale): void {
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent(LOCALE_CHANGED_EVENT, { detail: { locale } }));
  }
}

/**
 * Determine initial UI locale:
 * 1. In Vitest: default to 'ru' unless localStorage['avateam.locale'] is explicitly set.
 * 2. Otherwise: localStorage -> <meta name="avateam-default-locale"> -> VITE_DEFAULT_LOCALE -> 'ru'.
 */
export function detectInitialLocale(): Locale {
  const stored = readStoredLocale();
  if (isTestEnv()) return stored ?? 'ru';
  return stored ?? readMetaDefaultLocale() ?? readEnvDefaultLocale() ?? 'ru';
}

export const currentLocale = ref<Locale>(detectInitialLocale());
export const serverDefaultCurrency = ref<string | null>(null);
const serverDefaultLocale = ref<Locale | null>(null);

setLocaleProvider(() => currentLocale.value);
setCurrencyProvider(() => serverDefaultCurrency.value);

let enLoadPromise: Promise<void> | null = null;

/**
 * Lazily load the English translation catalog chunk on demand.
 * Static import of `@avateam/shared/i18n/en` is avoided so Russian production
 * critical-path bundles do not pay the EN catalog byte cost.
 */
export async function ensureLocaleLoaded(locale: Locale): Promise<void> {
  if (locale !== 'en' || hasLocaleCatalog('en')) return;
  if (!enLoadPromise) {
    enLoadPromise = import('@avateam/shared/i18n/en')
      .then(({ EN_CATALOG }) => {
        registerLocaleCatalog('en', EN_CATALOG);
      })
      .finally(() => {
        enLoadPromise = null;
      });
  }
  await enLoadPromise;
}

/** Pre-mount boot helper: loads active locale chunk and syncs <html lang>. */
export async function initLocale(): Promise<Locale> {
  await ensureLocaleLoaded(currentLocale.value);
  syncDocumentLang(currentLocale.value);
  return currentLocale.value;
}

let localeMutationSeq = 0;
let persistLocaleController: AbortController | null = null;

/** Monotonic counter incremented on explicit client locale switches (guards against stale /auth/me). */
export function getLocaleMutationSeq(): number {
  return localeMutationSeq;
}

async function persistUserLocale(next: Locale | null): Promise<void> {
  if (typeof fetch !== 'function') return;
  let authToken: string | null = null;
  try {
    authToken = typeof localStorage !== 'undefined' ? localStorage.getItem(TOKEN_STORAGE_KEY) : null;
  } catch {
    return;
  }
  if (!authToken) return;
  persistLocaleController?.abort();
  const controller = new AbortController();
  persistLocaleController = controller;
  try {
    await fetch('/api/auth/profile', {
      method: 'PATCH',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
        ...(next ? { 'X-Locale': next } : {}),
      },
      body: JSON.stringify({ locale: next }),
    });
  } catch {
    // Best-effort remote sync (or aborted by a newer switch); local preference is already applied.
  } finally {
    if (persistLocaleController === controller) persistLocaleController = null;
  }
}

/**
 * Switch active UI locale: ensures catalog chunk is loaded first, updates reactive
 * state, persists to localStorage, syncs <html lang>, notifies listeners, and
 * optionally persists to the authenticated user's profile.
 */
export async function setLocale(
  next: Locale,
  opts?: { persistRemote?: boolean },
): Promise<void> {
  const seq = ++localeMutationSeq;
  await ensureLocaleLoaded(next);
  if (seq !== localeMutationSeq) return;
  currentLocale.value = next;
  writeStoredLocale(next);
  syncDocumentLang(next);
  dispatchLocaleChanged(next);
  if (opts?.persistRemote !== false) {
    void persistUserLocale(next);
  }
}

/**
 * Clear manual localStorage override and revert to server/build default locale.
 * Used when the user selects "System default" in their profile settings.
 */
export async function resetToDefaultLocale(): Promise<Locale> {
  const seq = ++localeMutationSeq;
  writeStoredLocale(null);
  const fallback: Locale =
    serverDefaultLocale.value
    ?? (isTestEnv() ? 'ru' : (readMetaDefaultLocale() ?? readEnvDefaultLocale() ?? 'ru'));
  await ensureLocaleLoaded(fallback);
  if (seq !== localeMutationSeq) return currentLocale.value;
  const changed = currentLocale.value !== fallback;
  currentLocale.value = fallback;
  syncDocumentLang(fallback);
  if (changed) dispatchLocaleChanged(fallback);
  return fallback;
}

export interface ServerLocaleConfig {
  userLocale?: Locale | null;
  defaultLocale?: Locale | null;
  defaultCurrency?: string | null;
  /** Optional seq captured before async request; skips locale change if user toggled meanwhile. */
  ifLocaleSeqUnchanged?: number;
}

/**
 * Synchronize locale and default currency from server config (/auth/me, /auth/login,
 * or /api/public/config). Explicit user DB preference always applies; server default
 * applies only when the user has not manually picked a locale in localStorage.
 */
export async function applyServerLocaleConfig(cfg: ServerLocaleConfig): Promise<void> {
  if (cfg.defaultCurrency !== undefined) {
    const cleaned = cfg.defaultCurrency?.trim().toUpperCase() || null;
    serverDefaultCurrency.value = cleaned;
  }

  const normalizedDefault = normalizeLocale(cfg.defaultLocale);
  if (normalizedDefault) {
    serverDefaultLocale.value = normalizedDefault;
  }

  if (cfg.ifLocaleSeqUnchanged !== undefined && cfg.ifLocaleSeqUnchanged !== localeMutationSeq) {
    return;
  }

  const seqAtStart = localeMutationSeq;
  const explicitUserLocale = normalizeLocale(cfg.userLocale);
  const savedLocale = readStoredLocale();

  let target: Locale | null = null;
  let saveLocally = false;
  if (explicitUserLocale) {
    target = explicitUserLocale;
    saveLocally = true;
  } else if (!savedLocale && normalizedDefault) {
    target = normalizedDefault;
  }

  if (!target) return;
  await ensureLocaleLoaded(target);
  if (localeMutationSeq !== seqAtStart) return;
  const changed = currentLocale.value !== target;
  currentLocale.value = target;
  if (saveLocally) writeStoredLocale(target);
  syncDocumentLang(target);
  if (changed) dispatchLocaleChanged(target);
}

/**
 * Fetch runtime default locale/currency before login when no local preference is saved.
 * Allows runtime AVATEAM_DEFAULT_LOCALE overrides without rebuilding the web bundle.
 */
export async function fetchPublicLocaleConfig(opts?: { force?: boolean }): Promise<void> {
  if (!opts?.force && (readStoredLocale() !== null || isTestEnv())) return;
  if (typeof fetch !== 'function') return;
  try {
    const res = await fetch('/api/public/config', { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as { defaultLocale?: unknown; defaultCurrency?: unknown };
    const defaultLocale = normalizeLocale(data.defaultLocale);
    const defaultCurrencyVal = typeof data.defaultCurrency === 'string' ? data.defaultCurrency : undefined;
    await applyServerLocaleConfig({
      ...(defaultLocale ? { defaultLocale } : {}),
      ...(defaultCurrencyVal !== undefined ? { defaultCurrency: defaultCurrencyVal } : {}),
    });
  } catch {
    // Best-effort runtime override; fall back to build-time/default locale.
  }
}

/** Header sent on every API request so server responses match active UI locale. */
export function localeHeader(): Record<string, string> {
  return { 'X-Locale': currentLocale.value };
}

/** Vue composable exposing reactive locale, translation functions, and formatters. */
export function useI18n() {
  return {
    locale: readonly(currentLocale),
    t,
    tc,
    tp,
    setLocale,
    formatMoney,
    formatDate,
    formatNumber,
    intlLocale,
  };
}

export {
  SUPPORTED_LOCALES,
  compareLocaleStrings,
  defaultCurrency,
  formatDate,
  formatMoney,
  formatNumber,
  getLocale,
  hasLocaleCatalog,
  i18n,
  intlLocale,
  normalizeLocale,
  pluralRu,
  pluralize,
  setDefaultCurrency,
  setDefaultLocale,
  t,
  tc,
  tp,
  type FormatDateOptions,
  type FormatMoneyOptions,
  type Locale,
  type TranslationParams,
};
