// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_BG_DARK, PAGE_BG_HC, PAGE_BG_LIGHT, pageBackground, syncDocumentChrome } from './color-scheme';
import { initTheme, isHighContrast, setHighContrast, setThemeMode, themeMode } from './theme';

vi.mock('./ui-prefs', () => ({ saveUiPrefs: vi.fn() }));

function matchMedia(matchesDark = false, matchesHc = false) {
  return (query: string) => ({
    matches: query.includes('prefers-contrast') ? matchesHc : query.includes('dark') ? matchesDark : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
}

beforeEach(() => {
  localStorage.clear();
  document.head.innerHTML = '';
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  vi.stubGlobal('matchMedia', matchMedia(false, false));
});

describe('pageBackground', () => {
  it('светлый, тёмный и высокий контраст', () => {
    expect(pageBackground(false)).toBe(PAGE_BG_LIGHT);
    expect(pageBackground(true)).toBe(PAGE_BG_DARK);
    expect(pageBackground(true, true)).toBe(PAGE_BG_HC);
  });
});

describe('syncDocumentChrome', () => {
  it('ставит color-scheme и theme-color по фону темы', () => {
    syncDocumentChrome(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.documentElement.style.background).toBe(PAGE_BG_DARK);
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(PAGE_BG_DARK);

    syncDocumentChrome(false);
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(PAGE_BG_LIGHT);

    document.documentElement.classList.add('hc');
    syncDocumentChrome(true);
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(PAGE_BG_HC);
  });
});

describe('theme', () => {
  it('ключ avateam-theme и класс .dark не меняются', () => {
    initTheme();
    setThemeMode('dark', false);
    expect(themeMode.value).toBe('dark');
    expect(localStorage.getItem('avateam-theme')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(PAGE_BG_DARK);

    setThemeMode('system', false);
    expect(localStorage.getItem('avateam-theme')).toBeNull();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('prefers-contrast включает класс hc и светлый фон', () => {
    vi.stubGlobal('matchMedia', matchMedia(false, true));
    initTheme();
    expect(document.documentElement.classList.contains('hc')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(PAGE_BG_HC);
  });

  it('тёмная тема при высоком контрасте не вешает класс dark', () => {
    const listeners = new Map<string, Array<(event: { matches: boolean }) => void>>();
    const state = { dark: true, hc: true };
    vi.stubGlobal('matchMedia', (query: string) => {
      const kind = query.includes('prefers-contrast') ? 'hc' : query.includes('dark') ? 'dark' : 'other';
      return {
        get matches() {
          return kind === 'hc' ? state.hc : kind === 'dark' ? state.dark : false;
        },
        addEventListener: (_type: string, cb: (event: { matches: boolean }) => void) => {
          const list = listeners.get(kind) ?? [];
          list.push(cb);
          listeners.set(kind, list);
        },
        removeEventListener: () => {},
      };
    });
    localStorage.setItem('avateam-theme', 'dark');
    initTheme();
    expect(themeMode.value).toBe('dark');
    expect(document.documentElement.classList.contains('hc')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(PAGE_BG_HC);

    state.hc = false;
    for (const cb of listeners.get('hc') ?? []) cb({ matches: false });
    expect(document.documentElement.classList.contains('hc')).toBe(false);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
  });

  it('theme-init не вешает dark вместе с высоким контрастом', () => {
    localStorage.setItem('avateam-theme', 'dark');
    vi.stubGlobal('matchMedia', matchMedia(true, true));
    const code = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../public/theme-init.js'), 'utf8');
    window.eval(code);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.classList.contains('hc')).toBe(true);
    expect(document.documentElement.style.background).toBe(PAGE_BG_HC);
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('ручной высокий контраст переживает серверную гидрацию setThemeMode(dark, false), но снимается явным выбором', () => {
    initTheme();
    setHighContrast(true);
    expect(isHighContrast.value).toBe(true);
    expect(localStorage.getItem('avateam-hc')).toBe('1');
    expect(document.documentElement.classList.contains('hc')).toBe(true);

    // Имитируем гидрацию настроек с сервера при загрузке (sync = false)
    setThemeMode('dark', false);
    expect(themeMode.value).toBe('dark');
    expect(isHighContrast.value).toBe(true);
    expect(localStorage.getItem('avateam-hc')).toBe('1');
    expect(document.documentElement.classList.contains('hc')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    // Имитируем перезагрузку: theme-init.js и initTheme() восстанавливают .hc
    document.documentElement.className = '';
    const code = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../public/theme-init.js'), 'utf8');
    window.eval(code);
    expect(document.documentElement.classList.contains('hc')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    initTheme();
    expect(isHighContrast.value).toBe(true);
    expect(document.documentElement.classList.contains('hc')).toBe(true);

    // Явный выбор пользователем (sync = true) снимает ручной высокий контраст
    setThemeMode('dark', true);
    expect(isHighContrast.value).toBe(false);
    expect(localStorage.getItem('avateam-hc')).toBeNull();
    expect(document.documentElement.classList.contains('hc')).toBe(false);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });
});
