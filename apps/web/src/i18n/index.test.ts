// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import {
  LOCALE_CHANGED_EVENT,
  LOCALE_STORAGE_KEY,
  applyServerLocaleConfig,
  currentLocale,
  defaultCurrency,
  detectInitialLocale,
  ensureLocaleLoaded,
  fetchPublicLocaleConfig,
  formatMoney,
  hasLocaleCatalog,
  initLocale,
  localeHeader,
  resetToDefaultLocale,
  serverDefaultCurrency,
  setLocale,
  t,
  useI18n,
} from './index';
import LanguageSwitcher from '../components/LanguageSwitcher.vue';
import { req, reqKeepalive, reqText } from '../http';
import { authHeader, clearAuth, login, logout, refreshMe, token } from '../auth';

const fetchMock = vi.fn<typeof fetch>();

function setMetaLocale(content: string | null): void {
  document.querySelector('meta[name="avateam-default-locale"]')?.remove();
  if (content !== null) {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'avateam-default-locale');
    meta.setAttribute('content', content);
    document.head.append(meta);
  }
}

beforeEach(async () => {
  vi.unstubAllEnvs();
  localStorage.clear();
  setMetaLocale(null);
  serverDefaultCurrency.value = null;
  await setLocale('ru', { persistRemote: false });
  localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setMetaLocale(null);
  localStorage.clear();
});

describe('detectInitialLocale', () => {
  it('defaults to ru in Vitest unless localStorage explicitly sets avateam.locale', () => {
    setMetaLocale('en');
    vi.stubEnv('VITE_DEFAULT_LOCALE', 'en');
    expect(detectInitialLocale()).toBe('ru');

    localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    expect(detectInitialLocale()).toBe('en');
  });

  it('follows localStorage -> meta -> VITE_DEFAULT_LOCALE -> ru outside test mode', () => {
    vi.stubEnv('MODE', 'production');
    vi.stubEnv('VITEST', '');

    expect(detectInitialLocale()).toBe('ru');

    vi.stubEnv('VITE_DEFAULT_LOCALE', 'en');
    expect(detectInitialLocale()).toBe('en');

    // Unreplaced Vite placeholder is ignored gracefully.
    setMetaLocale('%VITE_DEFAULT_LOCALE%');
    expect(detectInitialLocale()).toBe('en');

    setMetaLocale('ru');
    expect(detectInitialLocale()).toBe('ru');

    setMetaLocale('en-US');
    expect(detectInitialLocale()).toBe('en');

    localStorage.setItem(LOCALE_STORAGE_KEY, 'ru');
    expect(detectInitialLocale()).toBe('ru');
  });
});

describe('ensureLocaleLoaded, initLocale, and setLocale', () => {
  it('lazily registers the EN catalog on demand and translates strings', async () => {
    await ensureLocaleLoaded('en');
    expect(hasLocaleCatalog('en')).toBe(true);

    const events: string[] = [];
    const listener = (ev: Event) => {
      events.push((ev as CustomEvent<{ locale: string }>).detail.locale);
    };
    window.addEventListener(LOCALE_CHANGED_EVENT, listener);
    try {
      await setLocale('en', { persistRemote: false });
    } finally {
      window.removeEventListener(LOCALE_CHANGED_EVENT, listener);
    }

    expect(currentLocale.value).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(localeHeader()).toEqual({ 'X-Locale': 'en' });
    expect(t('Язык интерфейса')).toBe('Interface language');
    expect(t('Вышло обновление Team ERP')).toBe('A new version of AVATEAM is available');
    expect(events).toEqual(['en']);
  });

  it('initLocale syncs document lang with active locale', async () => {
    document.documentElement.lang = '';
    const resolved = await initLocale();
    expect(resolved).toBe('ru');
    expect(document.documentElement.lang).toBe('ru');
  });

  it('persists locale remotely via PATCH /api/auth/profile when authenticated', async () => {
    localStorage.setItem('avateam.token', 'secret-token');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 1, locale: 'en' })));

    await setLocale('en');
    await new Promise((r) => setTimeout(r, 0));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/profile',
      expect.objectContaining({
        method: 'PATCH',
        headers: expect.objectContaining({
          Authorization: 'Bearer secret-token',
          'X-Locale': 'en',
        }),
        body: JSON.stringify({ locale: 'en' }),
      }),
    );
  });

  it('does not send profile PATCH when unauthenticated or persistRemote is false', async () => {
    await setLocale('en');
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();

    localStorage.setItem('avateam.token', 'secret-token');
    await setLocale('ru', { persistRemote: false });
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('applyServerLocaleConfig, resetToDefaultLocale, and fetchPublicLocaleConfig', () => {
  it('applies server defaultCurrency and delegates to formatMoney', async () => {
    await applyServerLocaleConfig({ defaultCurrency: 'eur' });
    expect(serverDefaultCurrency.value).toBe('EUR');
    expect(defaultCurrency()).toBe('EUR');
    expect(formatMoney(250)).toBe('250\u00a0€');

    await applyServerLocaleConfig({ defaultCurrency: null });
    expect(serverDefaultCurrency.value).toBeNull();
    expect(defaultCurrency()).toBe('RUB');
  });

  it('applies server defaultLocale when user has not manually picked a locale', async () => {
    await applyServerLocaleConfig({ defaultLocale: 'en', defaultCurrency: 'USD' });
    expect(currentLocale.value).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    expect(formatMoney(1250)).toBe('$1,250');
  });

  it('respects manual localStorage pick over server defaultLocale, but honors explicit userLocale', async () => {
    await setLocale('ru', { persistRemote: false });
    await applyServerLocaleConfig({ userLocale: null, defaultLocale: 'en' });
    expect(currentLocale.value).toBe('ru');

    await applyServerLocaleConfig({ userLocale: 'en', defaultLocale: 'ru' });
    expect(currentLocale.value).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');

    // Resetting to system default clears localStorage and uses server defaultLocale ('ru').
    const reverted = await resetToDefaultLocale();
    expect(reverted).toBe('ru');
    expect(currentLocale.value).toBe('ru');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  it('fetches /api/public/config when forced or outside test mode without stored locale', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ defaultLocale: 'en', defaultCurrency: 'USD' })),
    );
    await fetchPublicLocaleConfig({ force: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/public/config', { cache: 'no-store' });
    expect(currentLocale.value).toBe('en');
    expect(serverDefaultCurrency.value).toBe('USD');

    // When stored locale is present, skips network fetch in non-test mode.
    fetchMock.mockReset();
    vi.stubEnv('MODE', 'production');
    vi.stubEnv('VITEST', '');
    localStorage.setItem(LOCALE_STORAGE_KEY, 'ru');
    await fetchPublicLocaleConfig();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('useI18n and LanguageSwitcher', () => {
  let app: App | undefined;
  let host: HTMLDivElement | undefined;

  afterEach(() => {
    app?.unmount();
    app = undefined;
    host?.remove();
    host = undefined;
  });

  it('renders accessible role="group" switcher and toggles EN / RU reactively', async () => {
    const i18nApi = useI18n();
    expect(i18nApi.locale.value).toBe('ru');

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(LanguageSwitcher, { persistRemote: false }) });
    app.mount(host);
    await nextTick();

    const group = host.querySelector<HTMLElement>('[data-test="language-switcher"]');
    expect(group?.getAttribute('role')).toBe('group');
    expect(group?.getAttribute('aria-label')).toBe('Язык интерфейса');

    const enBtn = host.querySelector<HTMLButtonElement>('[data-test="lang-en"]')!;
    const ruBtn = host.querySelector<HTMLButtonElement>('[data-test="lang-ru"]')!;
    expect(ruBtn.getAttribute('aria-pressed')).toBe('true');
    expect(enBtn.getAttribute('aria-pressed')).toBe('false');

    enBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(i18nApi.locale.value).toBe('en');
    expect(group?.getAttribute('aria-label')).toBe('Interface language');
    expect(enBtn.getAttribute('aria-pressed')).toBe('true');
    expect(ruBtn.getAttribute('aria-pressed')).toBe('false');

    ruBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(i18nApi.locale.value).toBe('ru');
    expect(ruBtn.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('HTTP and auth X-Locale header propagation + server locale sync', () => {
  afterEach(() => {
    clearAuth();
  });

  it('sends X-Locale header across req, reqKeepalive, reqText, and auth requests', async () => {
    await setLocale('en', { persistRemote: false });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
    await req('/api/ping');
    expect(fetchMock.mock.calls[0]![1]?.headers).toMatchObject({ 'X-Locale': 'en' });

    fetchMock.mockResolvedValueOnce(new Response('ok'));
    expect(reqKeepalive('/api/save', 'PATCH', { a: 1 })).toBe(true);
    expect(fetchMock.mock.calls[1]![1]?.headers).toMatchObject({ 'X-Locale': 'en' });

    fetchMock.mockResolvedValueOnce(new Response('csv;data'));
    await reqText('/api/export.csv');
    expect(fetchMock.mock.calls[2]![1]?.headers).toMatchObject({ 'X-Locale': 'en' });

    expect(authHeader()).toMatchObject({ 'X-Locale': 'en' });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({
        token: 'tok-1',
        user: { id: 42, login: 'alice', name: 'Alice', role: 'member', locale: 'ru', canFinance: false },
        defaultCurrency: 'EUR',
      })),
    );
    expect(await login('alice', 'secret')).toBe(true);
    expect(fetchMock.mock.calls[3]![1]?.headers).toMatchObject({ 'X-Locale': 'en' });
    expect(currentLocale.value).toBe('ru');
    expect(serverDefaultCurrency.value).toBe('EUR');

    token.value = 'tok-1';
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({
        id: 42,
        login: 'alice',
        name: 'Alice',
        role: 'member',
        locale: 'en',
        defaultLocale: 'ru',
        defaultCurrency: 'USD',
      })),
    );
    await refreshMe();
    expect(fetchMock.mock.calls[4]![1]?.headers).toMatchObject({ 'X-Locale': 'ru' });
    expect(currentLocale.value).toBe('en');
    expect(serverDefaultCurrency.value).toBe('USD');

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
    await logout();
    expect(fetchMock.mock.calls[5]![1]?.headers).toMatchObject({ 'X-Locale': 'en' });
  });
});

