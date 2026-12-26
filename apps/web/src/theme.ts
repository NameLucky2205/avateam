import { readonly, ref, type Ref } from 'vue';
import { syncDocumentChrome } from './color-scheme';
import { saveUiPrefs } from './ui-prefs';

// Управление темой: Светлая / Тёмная / Системная + режим высокого контраста (.hc).
// Выбор сохраняется в localStorage ('dark' | 'light'), «Системная» = отсутствие
// ключа (берётся prefers-color-scheme). Палитра .hc всегда светлая, поэтому при
// активном .hc класс .dark снимается и реактивный флаг isDark синхронно = false.

const STORAGE_KEY = 'avateam-theme';
const HC_STORAGE_KEY = 'avateam-hc';

export type ThemeMode = 'light' | 'dark' | 'system';

const dark = ref(false);
const highContrast = ref(false);
const mode = ref<ThemeMode>('system');
let manualHc = false;
let previewOverride: 'light' | 'dark' | 'hc' | null = null;
let applyingClass = false;
let classObserver: MutationObserver | null = null;

function prefersContrast(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-contrast: more)').matches
  );
}

function prefersDark(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

function resolve(m: ThemeMode): boolean {
  return m === 'system' ? prefersDark() : m === 'dark';
}

function applyTheme(): void {
  const hc = previewOverride !== null ? previewOverride === 'hc' : (manualHc || prefersContrast());
  const effectiveDark = previewOverride !== null ? previewOverride === 'dark' : (!hc && resolve(mode.value));
  highContrast.value = hc;
  dark.value = effectiveDark;
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  applyingClass = true;
  try {
    root.classList.toggle('hc', hc);
    // Палитра HC светлая. Класс .dark оставил бы утилиты Tailwind dark:* (светлый
    // текст) на белом холсте. Режим темы в localStorage при этом не меняется.
    root.classList.toggle('dark', effectiveDark);
    syncDocumentChrome(effectiveDark);
  } finally {
    classObserver?.takeRecords();
    applyingClass = false;
  }
}

function observeRootClass(): void {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
  classObserver?.disconnect();
  classObserver = new MutationObserver(() => {
    if (applyingClass || previewOverride !== null) return;
    const root = document.documentElement;
    const hasHc = root.classList.contains('hc');
    const wantsHc = hasHc || prefersContrast();
    manualHc = hasHc && !prefersContrast();
    if (highContrast.value !== wantsHc || (wantsHc && root.classList.contains('dark'))) {
      applyTheme();
      return;
    }
    const domDark = !wantsHc && root.classList.contains('dark');
    if (dark.value !== domDark) {
      dark.value = domDark;
      syncDocumentChrome(domDark);
    }
  });
  classObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
}

/** Применяет сохранённую (или системную) тему. Вызывать один раз при старте. */
export function initTheme(): void {
  let saved: string | null = null;
  let savedHc: string | null = null;
  try {
    if (typeof localStorage !== 'undefined') {
      saved = localStorage.getItem(STORAGE_KEY);
      savedHc = localStorage.getItem(HC_STORAGE_KEY);
    }
  } catch {
    saved = null;
    savedHc = null;
  }
  mode.value = saved === 'dark' || saved === 'light' ? saved : 'system';
  manualHc = savedHc === '1';
  previewOverride = null;
  applyTheme();
  observeRootClass();

  // В системном режиме реагируем на смену системной темы и контраста на лету.
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (mode.value === 'system') applyTheme();
    });
    window.matchMedia('(prefers-contrast: more)').addEventListener('change', () => {
      applyTheme();
    });
  }
}

/** Включает или отключает автономный режим высокого контраста (.hc). */
export function setHighContrast(enabled: boolean): void {
  previewOverride = null;
  manualHc = enabled;
  try {
    if (typeof localStorage !== 'undefined') {
      if (enabled) localStorage.setItem(HC_STORAGE_KEY, '1');
      else localStorage.removeItem(HC_STORAGE_KEY);
    }
  } catch {
    /* приватный режим / переполнение */
  }
  applyTheme();
}

/** Задаёт режим темы и сохраняет выбор — локально и на сервере. */
export function setThemeMode(m: ThemeMode, sync = true): void {
  previewOverride = null;
  mode.value = m;
  // Гидрация настроек с сервера при загрузке (sync === false) не должна сбрасывать
  // ручной режим высокого контраста (.hc) — его снимает только явный выбор темы.
  if (sync && manualHc) {
    manualHc = false;
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(HC_STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
  applyTheme();
  try {
    if (typeof localStorage !== 'undefined') {
      if (m === 'system') localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, m);
    }
  } catch {
    /* приватный режим / переполнение — выбор просто не сохранится */
  }
  // На сервер — чтобы вид совпадал на другом устройстве (см. ui-prefs.ts).
  if (sync) saveUiPrefs({ theme: m });
}

/** Переключает светлую/тёмную (из шапки). Явный выбор (не «Системная»). */
export function toggleTheme(): void {
  setThemeMode(dark.value ? 'light' : 'dark');
}

/** Явно задаёт тёмную/светлую тему (обратная совместимость). */
export function setTheme(isDark: boolean): void {
  setThemeMode(isDark ? 'dark' : 'light');
}

/** Временный предпросмотр темы (для витрины UI-Kit) без записи в localStorage и на сервер. */
export function previewTheme(choice: 'light' | 'dark' | 'hc' | null): void {
  previewOverride = choice;
  applyTheme();
}

/** Реактивный флаг текущей тёмной темы (всегда false при активном .hc). */
export const isDark: Readonly<Ref<boolean>> = readonly(dark);
/** Реактивный флаг режима высокого контраста (.hc или prefers-contrast: more). */
export const isHighContrast: Readonly<Ref<boolean>> = readonly(highContrast);
/** Реактивный режим темы: light | dark | system (только чтение). */
export const themeMode: Readonly<Ref<ThemeMode>> = readonly(mode);
