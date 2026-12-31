import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'index.css'), 'utf8');
const initJs = readFileSync(join(here, '../public/theme-init.js'), 'utf8');
const schemeTs = readFileSync(join(here, 'color-scheme.ts'), 'utf8');
const tokens = JSON.parse(readFileSync(join(here, '../../../docs/design/v2/tokens.v2.json'), 'utf8')) as {
  semantic: { color: Record<string, Record<string, { $value: string }>> };
};

const LEGACY = [
  '--background', '--foreground', '--card', '--card-foreground', '--popover', '--popover-foreground',
  '--primary', '--primary-foreground', '--secondary', '--secondary-foreground', '--muted', '--muted-foreground',
  '--accent', '--accent-foreground', '--destructive', '--destructive-foreground', '--success', '--warning',
  '--border', '--input', '--ring', '--sidebar', '--radius',
];

function block(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error(`нет границ ${start} … ${end}`);
  return src.slice(a, b);
}

function props(src: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of src.split('\n')) {
    const m = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*(.+);$/);
    if (!m) continue;
    const name = m[1];
    const value = m[2];
    // Группы обязательны в шаблоне; без них строка не объявление переменной.
    if (name === undefined || value === undefined) continue;
    map[name] = value.trim();
  }
  return map;
}

function resolve(name: string, maps: Record<string, string>[], depth = 0): string {
  if (depth > 12) throw new Error(`цикл ${name}`);
  let raw: string | undefined;
  for (const map of maps) if (name in map) { raw = map[name]; break; }
  if (raw === undefined) throw new Error(`нет ${name}`);
  const one = raw.match(/^var\((--[a-z0-9-]+)\)$/);
  const ref = one?.[1];
  // Нет var(--…) — это конечное значение (hex примитива или составное).
  if (ref === undefined) return raw;
  return resolve(ref, maps, depth + 1);
}

function palette(theme: string): Record<string, { $value: string }> {
  const found = tokens.semantic.color[theme];
  if (!found) throw new Error(`нет палитры ${theme}`);
  return found;
}

function tokenValue(theme: string, name: string): string {
  const node = palette(theme)[name];
  if (!node) throw new Error(`нет токена ${theme}.${name}`);
  return node.$value;
}

const primitive = block(css, 'ds-v2:primitive:start', 'ds-v2:primitive:end');
const root = props(block(css, ':root {', '.dark {'));
const dark = props(block(css, '.dark {', '@media (prefers-contrast'));
const hc = props(block(css, '@media (prefers-contrast: more)', '@theme inline'));

describe('CSS-токены DS v2', () => {
  it('hex семантики лежит только в примитивах', () => {
    const rest = css.slice(css.indexOf('ds-v2:primitive:end')).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(rest).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    for (const theme of ['light', 'dark', 'high-contrast']) {
      for (const node of Object.values(palette(theme))) {
        expect(primitive.toLowerCase()).toContain(String(node.$value).toLowerCase());
      }
    }
  });

  it('старые имена shadcn остаются алиасами', () => {
    const semantic = block(css, 'ds-v2:semantic:start', 'ds-v2:semantic:end');
    for (const name of LEGACY) {
      expect(semantic, name).toMatch(new RegExp(`${name}:\\s*var\\(--`));
    }
    for (const name of ['--color-background', '--radius-sm', '--radius-md', '--radius-lg', '--radius-xl']) {
      expect(css).toContain(`${name}:`);
    }
  });

  it('светлая, тёмная и HC раскрываются в bg-canvas и accent-solid', () => {
    expect(resolve('--color-bg-canvas', [root])).toBe(tokenValue('light', 'bg-canvas'));
    expect(resolve('--color-bg-canvas', [dark, root])).toBe(tokenValue('dark', 'bg-canvas'));
    expect(resolve('--color-bg-canvas', [hc, root])).toBe(tokenValue('high-contrast', 'bg-canvas'));
    expect(resolve('--background', [root])).toBe(tokenValue('light', 'bg-canvas'));
    expect(resolve('--background', [dark, root])).toBe(tokenValue('dark', 'bg-canvas'));
    expect(resolve('--background', [hc, root])).toBe(tokenValue('high-contrast', 'bg-canvas'));
    expect(resolve('--primary', [root])).toBe(tokenValue('light', 'accent-solid'));
    expect(resolve('--primary', [dark, root])).toBe(tokenValue('dark', 'accent-solid'));
    expect(resolve('--foreground', [dark, root])).toBe(tokenValue('dark', 'text-primary'));
    expect(resolve('--card', [dark, root])).toBe(tokenValue('dark', 'depth-card'));
  });

  it('высокий контраст объявлен один раз, синхронизирован между prefers-contrast и .hc и не подменяет шрифты Tailwind', () => {
    const canvas = css.match(/--color-bg-canvas:\s*var\(--ds-raw-high-contrast-bg-canvas\)/g);
    expect(canvas).toHaveLength(1);
    expect(css).not.toMatch(/--font-sans:\s*var\(--ds-font-sans\)/);
    expect(css).not.toMatch(/--font-mono:\s*var\(--ds-font-mono\)/);
    expect(initJs).toContain('dark && !hc');

    const mediaHcBlock = block(css, '@media (prefers-contrast: more)', '/* Автономный режим высокого контраста');
    const classHcBlock = block(css, ':root.hc,', '/* ds-v3:logo:start');
    for (const [label, b] of [['@media (prefers-contrast: more)', mediaHcBlock], [':root.hc', classHcBlock]] as const) {
      expect(b, `${label} --ds-hc-bg-canvas`).toContain('--ds-hc-bg-canvas: var(--ds-raw-high-contrast-bg-canvas);');
      expect(b, `${label} --color-border-subtle`).toContain('--color-border-subtle: var(--ds-raw-high-contrast-border-subtle);');
      expect(b, `${label} --color-depth-border-card`).toContain('--color-depth-border-card: var(--ds-raw-high-contrast-depth-border-card);');
      expect(b, `${label} --state-hover-overlay`).toContain('--state-hover-overlay: oklch(0% 0 0 / 0.06);');
      expect(b, `${label} --state-pressed-overlay`).toContain('--state-pressed-overlay: oklch(0% 0 0 / 0.12);');
    }
    expect(resolve('--color-border-subtle', [hc, root])).toBe('#595d66');
    expect(resolve('--color-depth-border-card', [hc, root])).toBe('#3f434a');

    // Мёртвые --sidebar-* переменные (кроме используемого --sidebar) удалены
    for (const dead of [
      '--sidebar-foreground', '--sidebar-primary', '--sidebar-primary-foreground',
      '--sidebar-accent', '--sidebar-accent-foreground', '--sidebar-border', '--sidebar-ring',
    ]) {
      expect(css, dead).not.toContain(`${dead}:`);
    }
    expect(css).toContain('--sidebar: var(--surface-app);');
    expect(css).toContain('--color-sidebar: var(--sidebar);');
    expect(css).toContain('--color-control-border: var(--control-border);');
  });

  it('связывает длительности и кривые движения с переменными CSS', () => {
    const motion = JSON.parse(readFileSync(join(here, '../../../docs/design/v2/tokens.v2.json'), 'utf8')).semantic.motion;
    for (const [name, token] of Object.entries(motion as Record<string, { $value: { duration: string; easing: string } }>)) {
      const key = (ref: string) => ref.split('.').at(-1)?.replace('}', '');
      expect(css).toContain(`--motion-duration-${name}: var(--ds-duration-${key(token.$value.duration)});`);
      expect(css).toContain(`--motion-ease-${name}: var(--ds-ease-${key(token.$value.easing)});`);
    }
    expect(css).toContain('--ds-duration-caret: 1000ms;');
    expect(css).toContain('@utility motion-*');
  });

  it('при уменьшении движения длительности и кривые обнуляются', () => {
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce/);
    expect(css).toContain('--ds-duration-fast: 0ms;');
    expect(css).toContain('--ds-ease-standard: linear;');
    expect(css).toContain('--ds-ease-enter: linear;');
    expect(css).toContain('--ds-ease-exit: linear;');
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('animation: none !important;');
    expect(reduced).toContain('transition: none !important;');
    expect(reduced).toContain('scroll-behavior: auto !important;');
  });

  it('фон до загрузки совпадает с page-bg', () => {
    const light = tokenValue('light', 'bg-canvas');
    const darkBg = tokenValue('dark', 'bg-canvas');
    const hcBg = tokenValue('high-contrast', 'bg-canvas');
    expect(schemeTs).toContain(`PAGE_BG_LIGHT = '${light}'`);
    expect(schemeTs).toContain(`PAGE_BG_DARK = '${darkBg}'`);
    expect(schemeTs).toContain(`PAGE_BG_HC = '${hcBg}'`);
    expect(initJs).toContain(light);
    expect(initJs).toContain(darkBg);
    expect(initJs).toContain(hcBg);
    expect(initJs).toContain("localStorage.getItem('avateam-theme')");
  });
});

describe('DS v3 · шаг 5: состояния контролов', () => {
  it('токены состояний объявлены и ссылаются только на var()/color-mix, без hex', () => {
    for (const name of ['--control-border', '--control-border-hover', '--control-focus-ring', '--control-invalid',
      '--control-invalid-ring', '--control-selected-bg', '--control-primary-hover']) {
      const m = css.match(new RegExp(`^\\s*${name}:\\s*(.+);$`, 'm'));
      expect(m, name).not.toBeNull();
      expect(m![1]).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    }
  });
  it('утилиты состояний и тёмные наложения на месте', () => {
    for (const u of ['state-hover', 'state-pressed', 'focus-ring', 'focus-ring-field', 'invalid-field']) {
      expect(css).toContain(`@utility ${u} {`);
    }
    const dark = css.slice(css.indexOf('.dark {'));
    expect(dark).toMatch(/--state-hover-overlay:\s*oklch\(100%/);
  });
});

describe('DS v3 · шаги 6а–6в: таблицы, обратная связь, виджеты', () => {
  it('токены объявлены без hex', () => {
    for (const name of ['--table-header-bg', '--table-row-hover', '--table-row-selected', '--table-divider',
      '--status-warning-border', '--skeleton-bg', '--chart-grid', '--chart-axis', '--kpi-value']) {
      const m = css.match(new RegExp(`^\\s*${name}:\\s*(.+);$`, 'm'));
      expect(m, name).not.toBeNull();
      expect(m![1]).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    }
  });
  it('палитра графиков — 8 категорий data-1…8 в светлой и тёмной теме', () => {
    for (let i = 1; i <= 8; i++) {
      expect(css).toMatch(new RegExp(`--color-data-${i}:\\s*var\\(--ds-raw-light-data-${i}\\)`));
    }
  });
});
