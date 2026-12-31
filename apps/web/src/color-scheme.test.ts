// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCENT_PRESETS,
  CARD_BG_DARK,
  CARD_BG_LIGHT,
  DEFAULT_ACCENT_COLOR,
  PAGE_BG_DARK,
  PAGE_BG_LIGHT,
  contrastRatio,
  findAccentPreset,
  initColorScheme,
  resetAccent,
  resolveAccentTokens,
  setAccent,
  syncDocumentChrome,
} from './color-scheme';

vi.mock('./ui-prefs', () => ({ saveUiPrefs: vi.fn() }));

const here = dirname(fileURLToPath(import.meta.url));
const indexCss = readFileSync(join(here, 'index.css'), 'utf8');

function extractBlock(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error(`Missing CSS block ${start} … ${end}`);
  return src.slice(a, b);
}

function parseCssVars(src: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of src.split('\n')) {
    const m = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*(.+);$/);
    if (!m?.[1] || !m[2]) continue;
    map[m[1]] = m[2].trim();
  }
  return map;
}

function resolveCssVar(name: string, maps: Record<string, string>[], depth = 0): string {
  if (depth > 12) throw new Error(`Cycle resolving ${name}`);
  let raw: string | undefined;
  for (const map of maps) {
    if (name in map) {
      raw = map[name];
      break;
    }
  }
  if (raw === undefined) throw new Error(`Missing CSS var ${name}`);
  const ref = raw.match(/^var\((--[a-z0-9-]+)\)$/)?.[1];
  return ref ? resolveCssVar(ref, maps, depth + 1) : raw;
}

const rootVars = parseCssVars(extractBlock(indexCss, ':root {', '.dark {'));
const darkVars = parseCssVars(extractBlock(indexCss, '.dark {', '@media (prefers-contrast'));
const hcVars = parseCssVars(extractBlock(indexCss, '@media (prefers-contrast: more)', '@theme inline'));

beforeEach(() => {
  localStorage.clear();
  document.head.innerHTML = '';
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  resetAccent();
});

describe('UX-21 (#220): WCAG 2.1 contrast for every accent preset in light and dark themes', () => {
  for (const preset of ACCENT_PRESETS) {
    it(`preset «${preset.name}» passes WCAG 2.1 in light theme`, () => {
      const t = preset.light;
      expect(contrastRatio(t.primaryForeground, t.primary), `${preset.name} light fg/primary`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.primaryForeground, t.primaryHover), `${preset.name} light fg/hover`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.ring, CARD_BG_LIGHT), `${preset.name} light ring/card`).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(t.ring, PAGE_BG_LIGHT), `${preset.name} light ring/bg`).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(t.ring, '#ffffff'), `${preset.name} light ring/white`).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(t.accentText, CARD_BG_LIGHT), `${preset.name} light text/card`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.accentText, PAGE_BG_LIGHT), `${preset.name} light text/bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.primary, CARD_BG_LIGHT), `${preset.name} light primary/card`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.primary, PAGE_BG_LIGHT), `${preset.name} light primary/bg`).toBeGreaterThanOrEqual(4.5);
    });

    it(`preset «${preset.name}» passes WCAG 2.1 in dark theme`, () => {
      const t = preset.dark;
      expect(contrastRatio(t.primaryForeground, t.primary), `${preset.name} dark fg/primary`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.primaryForeground, t.primaryHover), `${preset.name} dark fg/hover`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.ring, CARD_BG_DARK), `${preset.name} dark ring/card`).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(t.ring, PAGE_BG_DARK), `${preset.name} dark ring/bg`).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(t.accentText, CARD_BG_DARK), `${preset.name} dark text/card`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.accentText, PAGE_BG_DARK), `${preset.name} dark text/bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.primary, CARD_BG_DARK), `${preset.name} dark primary/card`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.primary, PAGE_BG_DARK), `${preset.name} dark primary/bg`).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('light default --primary passes WCAG AA on white, bg-primary/10, bg-muted/50, and white-on-primary', () => {
    const primary = resolveCssVar('--primary', [rootVars]);
    const onPrimary = resolveCssVar('--primary-foreground', [rootVars]);
    const muted = resolveCssVar('--muted', [rootVars]);
    const blend = (fgHex: string, bgHex: string, alpha: number): string => {
      const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
      const [r1, g1, b1] = p(fgHex);
      const [r2, g2, b2] = p(bgHex);
      const ch = (a: number, b: number) => Math.round(a * alpha + b * (1 - alpha)).toString(16).padStart(2, '0');
      return `#${ch(r1!, r2!)}${ch(g1!, g2!)}${ch(b1!, b2!)}`;
    };
    const primary10OnWhite = blend(primary, '#ffffff', 0.1);
    const primary10OnPage = blend(primary, PAGE_BG_LIGHT, 0.1);
    const muted50OnPage = blend(muted, PAGE_BG_LIGHT, 0.5);

    expect(contrastRatio(primary, '#ffffff')).toBeGreaterThanOrEqual(6.3);
    expect(contrastRatio('#ffffff', primary)).toBeGreaterThanOrEqual(6.3);
    expect(contrastRatio(onPrimary, primary)).toBeGreaterThanOrEqual(6.3);
    expect(contrastRatio(primary, primary10OnWhite)).toBeGreaterThanOrEqual(5.3);
    expect(contrastRatio(primary, primary10OnPage)).toBeGreaterThanOrEqual(5.3);
    expect(contrastRatio(primary, muted50OnPage)).toBeGreaterThanOrEqual(5.7);
  });

  it('switches inline CSS tokens between light and dark themes for Graphite, Indigo, Purple', () => {
    for (const name of ['Графит', 'Индиго', 'Фиолетовый']) {
      const preset = ACCENT_PRESETS.find((p) => p.name === name)!;
      setAccent(preset.accent, false);

      // Light mode
      document.documentElement.classList.remove('dark');
      syncDocumentChrome(false);
      expect(document.documentElement.style.getPropertyValue('--primary')).toBe(preset.light.primary);
      expect(document.documentElement.style.getPropertyValue('--primary-foreground')).toBe(preset.light.primaryForeground);
      expect(document.documentElement.style.getPropertyValue('--ring')).toBe(preset.light.ring);
      expect(document.documentElement.style.getPropertyValue('--color-focus-ring')).toBe(preset.light.ring);
      expect(document.documentElement.style.getPropertyValue('--v5b-selected-bg')).toContain(preset.light.primary);
      expect(document.documentElement.style.getPropertyValue('--v5b-selected-border')).toContain(preset.light.primary);
      expect(document.documentElement.style.getPropertyValue('--sidebar-primary')).toBe('');

      // Dark mode
      document.documentElement.classList.add('dark');
      syncDocumentChrome(true);
      expect(document.documentElement.style.getPropertyValue('--primary')).toBe(preset.dark.primary);
      expect(document.documentElement.style.getPropertyValue('--primary-foreground')).toBe(preset.dark.primaryForeground);
      expect(document.documentElement.style.getPropertyValue('--ring')).toBe(preset.dark.ring);
      expect(document.documentElement.style.getPropertyValue('--color-focus-ring')).toBe(preset.dark.ring);
      expect(document.documentElement.style.getPropertyValue('--v5b-selected-bg')).toContain(preset.dark.primary);
      expect(document.documentElement.style.getPropertyValue('--v5b-selected-border')).toContain(preset.dark.primary);
      expect(document.documentElement.style.getPropertyValue('--sidebar-primary')).toBe('');
    }
  });

  it('clears accent overrides in high-contrast (.hc) mode and for default blue', () => {
    const graphite = ACCENT_PRESETS.find((p) => p.name === 'Графит')!;
    setAccent(graphite.accent, false);
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe(graphite.light.primary);

    document.documentElement.classList.add('hc');
    syncDocumentChrome(true);
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--v5b-selected-bg')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--v5b-selected-border')).toBe('');

    document.documentElement.classList.remove('hc');
    setAccent(DEFAULT_ACCENT_COLOR, false);
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--v5b-selected-bg')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--v5b-selected-border')).toBe('');
  });

  it('migrates legacy pre-UX-21 preset hexes from localStorage to WCAG-compliant presets', () => {
    for (const legacy of ['#3f9142', '#0d9488', '#4f46e5', '#7c3aed', '#db2777', '#ea580c', '#dc2626', '#475569']) {
      const matched = findAccentPreset(legacy);
      expect(matched, legacy).toBeDefined();
      localStorage.setItem('avateam-accent', legacy);
      document.documentElement.classList.add('dark');
      initColorScheme();
      expect(document.documentElement.style.getPropertyValue('--primary')).toBe(matched!.dark.primary);
      expect(document.documentElement.style.getPropertyValue('--ring')).toBe(matched!.dark.ring);
      document.documentElement.classList.remove('dark');
    }
  });

  it('computes accessible foreground and ring tokens for arbitrary custom colors', () => {
    for (const custom of ['#1a1a2e', '#fde047', '#00bcd4', '#8b5cf6']) {
      for (const dark of [false, true]) {
        const t = resolveAccentTokens(custom, dark);
        const card = dark ? CARD_BG_DARK : CARD_BG_LIGHT;
        expect(contrastRatio(t.primaryForeground, t.primary), `${custom} dark=${dark} fg/p`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(t.ring, card), `${custom} dark=${dark} ring/card`).toBeGreaterThanOrEqual(3.0);
        expect(contrastRatio(t.accentText, card), `${custom} dark=${dark} text/card`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('UX-22 (#221): --warning-foreground readability in light, dark, and high-contrast themes', () => {
  it('passes WCAG AA (>= 4.5:1) against card, background, white, and warning subtle tint in light theme', () => {
    const fg = resolveCssVar('--warning-foreground', [rootVars]);
    const card = resolveCssVar('--card', [rootVars]);
    const bg = resolveCssVar('--background', [rootVars]);
    const subtle = resolveCssVar('--color-warning-subtle', [rootVars]);

    expect(contrastRatio(fg, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fg, card)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fg, subtle)).toBeGreaterThanOrEqual(4.5);
  });

  it('passes WCAG AA (>= 4.5:1) against dark card, background, and warning subtle tint in dark theme', () => {
    const fg = resolveCssVar('--warning-foreground', [darkVars, rootVars]);
    const card = resolveCssVar('--card', [darkVars, rootVars]);
    const bg = resolveCssVar('--background', [darkVars, rootVars]);
    const subtle = resolveCssVar('--color-warning-subtle', [darkVars, rootVars]);

    expect(contrastRatio(fg, card)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fg, subtle)).toBeGreaterThanOrEqual(4.5);
  });

  it('passes WCAG AA (>= 4.5:1) in high-contrast theme and exposes Tailwind color token', () => {
    const fg = resolveCssVar('--warning-foreground', [hcVars, rootVars]);
    expect(contrastRatio(fg, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(indexCss).toContain('--color-warning-foreground: var(--warning-foreground);');
  });
});

describe('UX-06/07/09/24 structural checks: header labels and unified focus-ring', () => {
  it('App.vue header uses Russian «Спросить ИИ», keeps bug report in user menu, and has no English AI Ask', () => {
    const appVue = readFileSync(join(here, 'App.vue'), 'utf8');
    const headerStart = appVue.indexOf('<header ');
    const headerEnd = appVue.indexOf('</header>', headerStart);
    const header = appVue.slice(headerStart, headerEnd);

    expect(header).not.toContain('AI Ask');
    expect(header).toMatch(/:?aria-label="(?:t\(')?Спросить ИИ(?:'\))?"/);
    expect(header).toMatch(/:?title="(?:t\(')?Спросить ИИ(?:'\))?"/);
    expect(header).toContain('xl:inline-flex');
    expect(header).toContain('Сообщить о проблеме');
  });

  it('UI primitives use unified focus-visible focus-ring without legacy focus:ring or ring-ring/50', () => {
    const uiFiles = [
      'components/ui/button/index.ts',
      'components/ui/input/Input.vue',
      'components/ui/textarea/Textarea.vue',
      'components/ui/select/SelectTrigger.vue',
      'components/ui/checkbox/Checkbox.vue',
      'components/ui/switch/Switch.vue',
      'components/ui/tabs/TabsTrigger.vue',
      'components/ui/tabs/TabsContent.vue',
      'components/ui/dialog/DialogContent.vue',
      'components/ui/sheet/SheetContent.vue',
      'components/ui/badge/index.ts',
    ];
    for (const rel of uiFiles) {
      const content = readFileSync(join(here, rel), 'utf8');
      expect(content, `${rel} must use focus-visible:focus-ring`).toMatch(/focus-visible:focus-ring(-field)?/);
      expect(content, `${rel} must not use legacy focus:ring`).not.toContain('focus:ring');
      expect(content, `${rel} must not use semi-transparent ring-ring/`).not.toContain('ring-ring/');
    }

    // Обёртки на базе единых примитивов UI-Kit наследуют focus-visible:focus-ring от DS Button / SegmentedControl / Switch.
    for (const rel of [
      'components/ui/segmented-control/SegmentedControl.vue',
      'components/ui/banner/Banner.vue',
      'mail/settings/MailToggle.vue',
      'overview/SegmentControl.vue',
    ]) {
      const content = readFileSync(join(here, rel), 'utf8');
      expect(content, `${rel} must delegate focus-ring to UI-Kit Button/SegmentedControl/Switch`).toMatch(/@\/components\/ui\/(button|segmented-control|switch)/);
      expect(content, `${rel} must not use legacy focus:ring`).not.toContain('focus:ring');
      expect(content, `${rel} must not use semi-transparent ring-ring/`).not.toContain('ring-ring/');
    }
  });
});
