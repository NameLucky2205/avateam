import { ref, type Ref } from 'vue';
import { saveUiPrefs } from './ui-prefs';
import { i18n } from '@/i18n';

// Цветовая схема: пользователь выбирает фирменный (акцентный) цвет — он применяется
// к токенам --primary / --primary-foreground / --ring / --color-focus-ring /
// --color-accent-* и --v5b-selected-bg / --v5b-selected-border.
// У каждого пресета отдельные токены для светлой и тёмной темы (UX-21, #220):
// контраст текста на кнопке ≥ 4.5:1 и кольца фокуса к фону/карточке ≥ 3.0:1 в
// обеих темах. При смене темы syncDocumentChrome обновляет переменные на <html>.

const STORAGE_KEY = 'avateam-accent';
const ACCENT_VARS = [
  '--primary',
  '--primary-foreground',
  '--ring',
  '--color-focus-ring',
  '--color-accent-solid',
  '--color-accent-solid-hover',
  '--color-accent-on-solid',
  '--color-accent-text',
  '--v5b-selected-bg',
  '--v5b-selected-border',
] as const;

// Пресет «Синий» = акцент DS v2 по умолчанию: semantic.color.light.accent-solid
// (= --ds-raw-light-accent-solid в index.css). Выбор этого пресета не пишет inline-
// переопределение — --primary остаётся токеном и сам меняется в тёмной/HC теме.
const DEFAULT_ACCENT = '#005fa3';
// Прежние hex пресета «Синий» (до DS v2 и до WCAG AA коррекции): сохранённое значение трактуем как «по умолчанию».
const LEGACY_DEFAULT_ACCENTS = ['#1f86c7', '#0075ca'];

const LIGHT_ON_SOLID = '#ffffff';
const DARK_ON_SOLID = '#0b121a';

/** Фон страницы до загрузки CSS: semantic.color.*.bg-canvas. Совпадает с theme-init.js. */
export const PAGE_BG_LIGHT = '#f8f9fa';
export const PAGE_BG_DARK = '#161616';
export const PAGE_BG_HC = '#ffffff';

/** Поверхность карточки по умолчанию (index.css --card). */
export const CARD_BG_LIGHT = '#fcfdfd';
export const CARD_BG_DARK = '#1e1e1f';

export interface AccentThemeTokens {
  primary: string;
  primaryHover: string;
  primaryForeground: string;
  ring: string;
  accentText: string;
}

export interface AccentPreset {
  name: string;
  /** Канонический hex пресета (ключ в UI и хранилище). */
  accent: string;
  /** Прежние hex этого пресета (до UX-21), чтобы сохранённый выбор мигрировал плавно. */
  aliases?: readonly string[];
  light: AccentThemeTokens;
  dark: AccentThemeTokens;
}

// Пресеты цветовых схем (акцент): пары светлая/тёмная из шкал DS v2 (index.css),
// все пары проверены по WCAG 2.1 (≥ 4.5:1 для текста на кнопке, ≥ 3.0:1 для кольца).
export const ACCENT_PRESETS: readonly AccentPreset[] = [
  {
    name: i18n('Синий'),
    accent: DEFAULT_ACCENT,
    aliases: LEGACY_DEFAULT_ACCENTS,
    light: {
      primary: DEFAULT_ACCENT,
      primaryHover: '#00528e',
      primaryForeground: '#fcfcfc',
      ring: '#0077cd',
      accentText: '#005da2',
    },
    dark: {
      primary: '#76b4f3',
      primaryHover: '#8ac4ff',
      primaryForeground: DARK_ON_SOLID,
      ring: '#4784c0',
      accentText: '#8ec3f9',
    },
  },
  {
    name: i18n('Зелёный'),
    accent: '#147e34',
    aliases: ['#3f9142'],
    light: {
      primary: '#147e34',
      primaryHover: '#126d2d',
      primaryForeground: LIGHT_ON_SOLID,
      ring: '#1d8b3d',
      accentText: '#126d2d',
    },
    dark: {
      primary: '#63a06c',
      primaryHover: '#79b582',
      primaryForeground: DARK_ON_SOLID,
      ring: '#51915c',
      accentText: '#96ce9d',
    },
  },
  {
    name: i18n('Бирюзовый'),
    accent: '#007a70',
    aliases: ['#0d9488'],
    light: {
      primary: '#007a70',
      primaryHover: '#006a61',
      primaryForeground: LIGHT_ON_SOLID,
      ring: '#00877c',
      accentText: '#006a61',
    },
    dark: {
      primary: '#579e95',
      primaryHover: '#6cb2a9',
      primaryForeground: DARK_ON_SOLID,
      ring: '#438f86',
      accentText: '#8dccc3',
    },
  },
  {
    name: i18n('Индиго'),
    accent: '#4e56d3',
    aliases: ['#4f46e5'],
    light: {
      primary: '#4e56d3',
      primaryHover: '#434ab8',
      primaryForeground: LIGHT_ON_SOLID,
      ring: '#5760e7',
      accentText: '#434ab8',
    },
    dark: {
      primary: '#7887df',
      primaryHover: '#8d9beb',
      primaryForeground: DARK_ON_SOLID,
      ring: '#6977d3',
      accentText: '#aab9ff',
    },
  },
  {
    name: i18n('Фиолетовый'),
    accent: '#7544cd',
    aliases: ['#7c3aed'],
    light: {
      primary: '#7544cd',
      primaryHover: '#653bb2',
      primaryForeground: LIGHT_ON_SOLID,
      ring: '#814edf',
      accentText: '#653bb2',
    },
    dark: {
      primary: '#967cdb',
      primaryHover: '#a991e7',
      primaryForeground: DARK_ON_SOLID,
      ring: '#886bce',
      accentText: '#c3afff',
    },
  },
  {
    name: i18n('Розовый'),
    accent: '#c62b7a',
    aliases: ['#db2777'],
    light: {
      primary: '#c62b7a',
      primaryHover: '#b5236e',
      primaryForeground: LIGHT_ON_SOLID,
      ring: '#c62b7a',
      accentText: '#9d1e60',
    },
    dark: {
      primary: '#cd6a93',
      primaryHover: '#db7fa5',
      primaryForeground: DARK_ON_SOLID,
      ring: '#bf5884',
      accentText: '#fa9dc2',
    },
  },
  {
    name: i18n('Оранжевый'),
    accent: '#b65400',
    aliases: ['#ea580c'],
    light: {
      primary: '#b65400',
      primaryHover: '#a54b00',
      primaryForeground: LIGHT_ON_SOLID,
      ring: '#b65400',
      accentText: '#904100',
    },
    dark: {
      primary: '#c97848',
      primaryHover: '#d78a5d',
      primaryForeground: DARK_ON_SOLID,
      ring: '#bb6733',
      accentText: '#f6a97e',
    },
  },
  {
    name: i18n('Красный'),
    accent: '#d02b31',
    aliases: ['#dc2626'],
    light: {
      primary: '#d02b31',
      primaryHover: '#be222a',
      primaryForeground: LIGHT_ON_SOLID,
      ring: '#d02b31',
      accentText: '#a51e24',
    },
    dark: {
      primary: '#d46b65',
      primaryHover: '#e27e78',
      primaryForeground: DARK_ON_SOLID,
      ring: '#c65954',
      accentText: '#ffa098',
    },
  },
  {
    name: i18n('Графит'),
    accent: '#5a6a7f',
    aliases: ['#475569'],
    light: {
      primary: '#5a6a7f',
      primaryHover: '#4e5c6e',
      primaryForeground: LIGHT_ON_SOLID,
      ring: '#65768c',
      accentText: '#4e5c6e',
    },
    dark: {
      primary: '#8590a0',
      primaryHover: '#98a2b2',
      primaryForeground: DARK_ON_SOLID,
      ring: '#758191',
      accentText: '#b4bfcd',
    },
  },
] as const;

function parseHex(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3
    ? clean.split('').map((ch) => ch + ch).join('')
    : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/** Относительная яркость по WCAG 2.1 (sRGB -> линейный свет). */
export function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

/** Коэффициент контрастности WCAG 2.1 между двумя hex-цветами (от 1 до 21). */
export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Выбирает белый или тёмный текст на кнопке с наибольшим контрастом. */
export function pickReadableForeground(bgHex: string): string {
  return contrastRatio(LIGHT_ON_SOLID, bgHex) >= contrastRatio(DARK_ON_SOLID, bgHex)
    ? LIGHT_ON_SOLID
    : DARK_ON_SOLID;
}

function mixHex(base: string, target: string, ratio: number): string {
  const a = parseHex(base);
  const b = parseHex(target);
  if (!a || !b) return base;
  return toHex(
    a[0] + (b[0] - a[0]) * ratio,
    a[1] + (b[1] - a[1]) * ratio,
    a[2] + (b[2] - a[2]) * ratio,
  );
}

/** Смещает пользовательский цвет к цели (чёрному/белому), пока контраст к фону не достигнет minRatio. */
function adjustForSurface(color: string, surface: string, target: string, minRatio: number): string {
  if (contrastRatio(color, surface) >= minRatio) return color;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i += 1) {
    const mid = (lo + hi) / 2;
    if (contrastRatio(mixHex(color, target, mid), surface) >= minRatio) hi = mid;
    else lo = mid;
  }
  return mixHex(color, target, hi);
}

/** Находит пресет по каноническому hex или прежнему alias. */
export function findAccentPreset(color: string): AccentPreset | undefined {
  const c = color.trim().toLowerCase();
  return ACCENT_PRESETS.find((p) => p.accent.toLowerCase() === c || p.aliases?.includes(c));
}

function isDefaultAccent(color: string): boolean {
  const c = color.trim().toLowerCase();
  return c === DEFAULT_ACCENT || LEGACY_DEFAULT_ACCENTS.includes(c);
}

/** Разрешает токены акцента для заданной темы (пресет или произвольный hex из <input type="color">). */
export function resolveAccentTokens(color: string, isDark: boolean): AccentThemeTokens {
  const preset = findAccentPreset(color);
  if (preset) return isDark ? preset.dark : preset.light;
  const normalized = color.trim().toLowerCase();
  const surface = isDark ? CARD_BG_DARK : CARD_BG_LIGHT;
  let primary = isDark
    ? adjustForSurface(normalized, surface, LIGHT_ON_SOLID, 4.5)
    : adjustForSurface(normalized, surface, DARK_ON_SOLID, 3.0);
  let primaryForeground = pickReadableForeground(primary);
  // Цвета со средней яркостью (~0.18) дают < 4.5:1 и с белым, и с тёмным текстом:
  // чуть сдвигаем primary к нужной полярности темы, чтобы текст кнопки прошёл AA.
  if (contrastRatio(primaryForeground, primary) < 4.5) {
    if (isDark) {
      primary = adjustForSurface(primary, DARK_ON_SOLID, LIGHT_ON_SOLID, 4.6);
      primaryForeground = DARK_ON_SOLID;
    } else {
      primary = adjustForSurface(primary, LIGHT_ON_SOLID, DARK_ON_SOLID, 4.6);
      primaryForeground = LIGHT_ON_SOLID;
    }
  }
  const primaryHover = isDark ? mixHex(primary, LIGHT_ON_SOLID, 0.12) : mixHex(primary, DARK_ON_SOLID, 0.12);
  const ring = isDark
    ? adjustForSurface(normalized, surface, LIGHT_ON_SOLID, 3.2)
    : adjustForSurface(normalized, surface, DARK_ON_SOLID, 3.2);
  const accentText = isDark
    ? adjustForSurface(normalized, surface, LIGHT_ON_SOLID, 4.6)
    : adjustForSurface(normalized, surface, DARK_ON_SOLID, 4.6);
  return { primary, primaryHover, primaryForeground, ring, accentText };
}

export function pageBackground(isDark: boolean, highContrast = false): string {
  if (highContrast) return PAGE_BG_HC;
  return isDark ? PAGE_BG_DARK : PAGE_BG_LIGHT;
}

const accentRef = ref<string>(DEFAULT_ACCENT);

function isDocumentDark(): boolean {
  if (typeof document === 'undefined') return false;
  const cl = document.documentElement.classList;
  return cl.contains('dark') && !cl.contains('hc');
}

function clearVars(): void {
  if (typeof document === 'undefined') return;
  const el = document.documentElement;
  for (const v of ACCENT_VARS) el.style.removeProperty(v);
}

function applyAccentForTheme(color: string, dark: boolean, highContrast = false): void {
  if (typeof document === 'undefined') return;
  if (highContrast || isDefaultAccent(color)) {
    clearVars();
    return;
  }
  const tokens = resolveAccentTokens(color, dark);
  const el = document.documentElement;
  el.style.setProperty('--primary', tokens.primary);
  el.style.setProperty('--primary-foreground', tokens.primaryForeground);
  el.style.setProperty('--ring', tokens.ring);
  el.style.setProperty('--color-focus-ring', tokens.ring);
  el.style.setProperty('--color-accent-solid', tokens.primary);
  el.style.setProperty('--color-accent-solid-hover', tokens.primaryHover);
  el.style.setProperty('--color-accent-on-solid', tokens.primaryForeground);
  el.style.setProperty('--color-accent-text', tokens.accentText);
  el.style.setProperty(
    '--v5b-selected-bg',
    dark
      ? `color-mix(in oklab, ${tokens.primary} 16%, transparent)`
      : `color-mix(in oklab, ${tokens.primary} 10%, transparent)`,
  );
  el.style.setProperty(
    '--v5b-selected-border',
    dark
      ? `color-mix(in oklab, ${tokens.primary} 42%, transparent)`
      : `color-mix(in oklab, ${tokens.primary} 34%, transparent)`,
  );
}

/** color-scheme, meta theme-color и акцентные токены для текущей темы. */
export function syncDocumentChrome(isDark: boolean): void {
  if (typeof document === 'undefined') return;
  const hc = document.documentElement.classList.contains('hc');
  const bg = pageBackground(isDark, hc);
  document.documentElement.style.colorScheme = hc || !isDark ? 'light' : 'dark';
  document.documentElement.style.background = bg;
  applyAccentForTheme(accentRef.value, isDark && !hc, hc);
  const head = document.head;
  if (!head) return;
  let meta = head.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    head.appendChild(meta);
  }
  meta.setAttribute('content', bg);
}

/** Установить акцентный цвет (применить + сохранить локально и на сервере). */
export function setAccent(color: string, sync = true): void {
  if (isDefaultAccent(color)) {
    resetAccent();
    if (sync) saveUiPrefs({ accent: DEFAULT_ACCENT });
    return;
  }
  const preset = findAccentPreset(color);
  const canonical = preset ? preset.accent : color;
  accentRef.value = canonical;
  const hc = typeof document !== 'undefined' && document.documentElement.classList.contains('hc');
  applyAccentForTheme(canonical, isDocumentDark(), hc);
  try {
    localStorage.setItem(STORAGE_KEY, canonical);
  } catch {
    /* приватный режим — просто не сохранится */
  }
  if (sync) saveUiPrefs({ accent: canonical });
}

/** Вернуть акцент по умолчанию (снять переопределение → токены из index.css). */
export function resetAccent(): void {
  accentRef.value = DEFAULT_ACCENT;
  clearVars();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** Применить сохранённую схему при старте. */
export function initColorScheme(): void {
  let saved: string | null = null;
  try {
    saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
  } catch {
    saved = null;
  }
  if (saved && isDefaultAccent(saved)) {
    resetAccent();
  } else if (saved) {
    const preset = findAccentPreset(saved);
    const canonical = preset ? preset.accent : saved;
    accentRef.value = canonical;
    const hc = typeof document !== 'undefined' && document.documentElement.classList.contains('hc');
    applyAccentForTheme(canonical, isDocumentDark(), hc);
  }
}

export const DEFAULT_ACCENT_COLOR = DEFAULT_ACCENT;
export const accent: Readonly<Ref<string>> = accentRef;
