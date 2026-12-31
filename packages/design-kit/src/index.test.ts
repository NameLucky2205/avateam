// @vitest-environment happy-dom
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createApp, h } from 'vue';
import {
  buildGlassIconSvg,
  buildV5bLogoSvg,
  findUiKitComponent,
  getGlassIconAssetUrl,
  getGlassIconPath,
  GLASS_ICON_NAMES,
  glassIconForKey,
  isGlassIconName,
  UI_KIT_MANIFEST,
  UI_KIT_VERSION,
  V5B_SPECTRUM,
  V5B_VECTOR_ICONS,
} from './index.js';
import { BrandEdge, BrandLogo, GlassIcon } from './vue.js';
import { registerDesignKitElements } from './elements.js';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('@avateam/design-kit V5-B vector core & assets', () => {
  it('bundles all 257 standalone Figma-ready vector SVG icons on disk and in registry', () => {
    expect(GLASS_ICON_NAMES.length).toBe(257);
    for (const name of GLASS_ICON_NAMES) {
      const svgPath = path.join(pkgRoot, 'assets', 'icons', 'svg', `${name}.svg`);
      expect(existsSync(svgPath), `missing vector svg: ${name}`).toBe(true);
      expect(statSync(svgPath).size).toBeGreaterThan(200);
      expect(V5B_VECTOR_ICONS[name], `missing vector registry entry: ${name}`).toBeTruthy();
    }
    const built = buildGlassIconSvg('sales', { size: 24 });
    expect(built).toContain('viewBox="0 0 20 20"');
    expect(built).toContain('class="v5b-glass-icon"');
    expect(built).toContain('class="v5b-gi-glass"');
    expect(built).toContain('class="v5b-gi-stroke"');
    expect(built).toContain('class="v5b-gi-accent"');
    expect(built).not.toContain('data-icon-variant');

    const mono = buildGlassIconSvg('plus', { size: 16, variant: 'mono' });
    expect(mono).toContain('data-icon-variant="mono"');
  });

  it('bundles V5-B SVG logo assets and builds inline SVGs', () => {
    for (const file of ['logo-light.svg', 'logo-dark.svg', 'favicon.svg']) {
      expect(existsSync(path.join(pkgRoot, 'assets', 'logo', file))).toBe(true);
    }
    const svgLight = buildV5bLogoSvg('light', { size: 32, title: 'AVATEAM' });
    expect(svgLight).toContain(V5B_SPECTRUM.light.start);
    expect(svgLight).toContain('width="32"');
    expect(svgLight).toContain('<title>AVATEAM</title>');
  });

  it('resolves semantic keys, static SVG paths, and bundler URLs', () => {
    expect(isGlassIconName('shield')).toBe(true);
    expect(isGlassIconName('git-branch')).toBe(true);
    expect(isGlassIconName('wallet')).toBe(true);
    expect(isGlassIconName('phone')).toBe(true);
    expect(isGlassIconName('not-an-icon')).toBe(false);
    expect(glassIconForKey('deal')).toBe('sales');
    expect(glassIconForKey('dev')).toBe('git-branch');
    expect(glassIconForKey('finance')).toBe('wallet');
    expect(glassIconForKey('type:project')).toBe('folder-kanban');
    expect(glassIconForKey('constructor', 'box')).toBe('box');
    expect(glassIconForKey('admin')).toBe('shield');
    expect(glassIconForKey('reports')).toBe('chart');
    expect(glassIconForKey('export')).toBe('download');
    expect(glassIconForKey('unknown', 'inbox')).toBe('inbox');
    expect(getGlassIconPath('mail', '/static/icons/')).toBe('/static/icons/svg/mail.svg');
    const asset = getGlassIconAssetUrl('sales');
    // Vite может встроить небольшой SVG в адрес вместо отдельного файла.
    if (asset.startsWith('data:image/svg+xml,')) {
      expect(decodeURIComponent(asset)).toMatch(/id=["']v5bg-sales["']/);
    } else {
      expect(asset).toContain('/assets/icons/svg/sales.svg');
    }
  });
});

describe('@avateam/design-kit/vue', () => {
  it('renders inline 3-layer V5-B vector SVG GlassIcon with unique gradient IDs', () => {
    const el = document.createElement('div');
    createApp({
      render: () => h('div', [
        h(GlassIcon, { name: 'sales', size: 28 }),
        h(GlassIcon, { name: 'plus', size: 18 }),
      ]),
    }).mount(el);
    const svgs = [...el.querySelectorAll('svg.v5b-glass-icon')];
    expect(svgs.length).toBe(2);
    expect(svgs[0]?.getAttribute('aria-hidden')).toBe('true');
    expect(svgs[0]?.getAttribute('viewBox')).toBe('0 0 20 20');
    expect(svgs[0]?.getAttribute('width')).toBe('28');
    expect(svgs[0]?.querySelector('.v5b-gi-glass')).toBeTruthy();
    expect(svgs[0]?.querySelector('.v5b-gi-stroke')).toBeTruthy();
    expect(svgs[0]?.querySelector('.v5b-gi-accent')).toBeTruthy();
    const id0 = svgs[0]?.querySelector('linearGradient')?.getAttribute('id');
    const id1 = svgs[1]?.querySelector('linearGradient')?.getAttribute('id');
    expect(id0).toBeTruthy();
    expect(id0).not.toBe(id1);
    expect(svgs[0]?.getAttribute('data-icon-variant')).toBeNull();
  });

  it('supports variant="mono" on GlassIcon via data-icon-variant attribute', () => {
    const el = document.createElement('div');
    createApp({
      render: () => h('div', [
        h(GlassIcon, { name: 'check', size: 16, variant: 'mono' }),
        h(GlassIcon, { name: 'check', size: 16, variant: 'glass' }),
      ]),
    }).mount(el);
    const svgs = [...el.querySelectorAll('svg.v5b-glass-icon')];
    expect(svgs[0]?.getAttribute('data-icon-variant')).toBe('mono');
    expect(svgs[1]?.getAttribute('data-icon-variant')).toBeNull();
  });

  it('renders BrandLogo and BrandEdge', () => {
    const el = document.createElement('div');
    createApp({
      render: () => h('div', [h(BrandEdge), h(BrandLogo, { size: 32, wordmark: 'Team ERP' })]),
    }).mount(el);
    expect(el.querySelector('.v5b-brand-edge')).toBeTruthy();
    expect(el.querySelector('.v5b-logo svg')?.getAttribute('width')).toBe('32');
    expect(el.querySelector('.v5b-logo-wordmark')?.textContent).toBe('Team ERP');
  });
});

describe('@avateam/design-kit/elements', () => {
  it('registers and renders framework-agnostic custom elements with inline SVG', () => {
    registerDesignKitElements();
    const host = document.createElement('div');
    host.innerHTML = `
      <v5b-brand-edge></v5b-brand-edge>
      <v5b-logo size="28" wordmark="AVATEAM"></v5b-logo>
      <v5b-glass-icon name="shield" size="24"></v5b-glass-icon>
    `;
    document.body.appendChild(host);
    expect(host.querySelector('v5b-brand-edge')?.classList.contains('v5b-brand-edge')).toBe(true);
    expect(host.querySelector('v5b-logo .v5b-logo-wordmark')?.textContent).toBe('AVATEAM');
    const svg = host.querySelector('v5b-glass-icon svg.v5b-glass-icon');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 20 20');
    expect(svg?.getAttribute('width')).toBe('24');
    expect(svg?.getAttribute('data-icon-variant')).toBeNull();
    expect(buildGlassIconSvg('constructor' as never, { size: -5, className: 'x" onload="alert(1)', gradientId: 'g"1' })).not.toContain('onload="alert');
    expect(buildGlassIconSvg('constructor' as never, { size: -5, className: 'x" onload="alert(1)', gradientId: 'g"1' })).toContain('width="20"');
    expect(buildV5bLogoSvg('__proto__' as never, { title: '<script>x</script>', size: Number.NaN })).toContain('&lt;script&gt;x&lt;/script&gt;');

    const iconEl = host.querySelector('v5b-glass-icon')!;
    iconEl.setAttribute('variant', 'mono');
    expect(iconEl.getAttribute('data-icon-variant')).toBe('mono');
    expect(iconEl.querySelector('svg.v5b-glass-icon')?.getAttribute('data-icon-variant')).toBe('mono');

    iconEl.setAttribute('variant', 'glass');
    expect(iconEl.getAttribute('data-icon-variant')).toBeNull();
    expect(iconEl.querySelector('svg.v5b-glass-icon')?.getAttribute('data-icon-variant')).toBeNull();
    host.remove();
  });
});

describe('@avateam/design-kit tokens.css v2.4', () => {
  const tokensCss = readFileSync(path.join(pkgRoot, 'styles', 'tokens.css'), 'utf8');

  function lum(hex: string): number {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  }

  function contrast(a: string, b: string): number {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  }

  it('defines unified z-index scale, mono variant rules, and compact density', () => {
    for (const [k, v] of [
      ['--z-sticky-cell', '10'],
      ['--z-sticky-head', '20'],
      ['--z-sticky-corner', '30'],
      ['--z-header', '40'],
      ['--z-ambient', '45'],
      ['--z-drawer', '50'],
      ['--z-modal', '60'],
      ['--z-popover', '70'],
      ['--z-confirm', '80'],
      ['--z-tooltip', '90'],
      ['--z-toast', '100'],
    ]) {
      expect(tokensCss).toContain(`${k}: ${v};`);
    }
    expect(tokensCss).toContain('.v5b-glass-icon[data-icon-variant="mono"]');
    expect(tokensCss).toContain('[data-density="compact"]');
    expect(tokensCss).toContain('html[data-contrast="more"]');
    expect(tokensCss).toContain('var(--control-focus-ring, #0077cd)');
    expect(tokensCss).toContain('var(--control-focus-ring, #4784c0)');
    expect(tokensCss).toContain('var(--control-focus-ring, #0065b0)');
  });

  it('defines crisp High Contrast glass icon press/selected opacities in both html.hc and prefers-contrast: more', () => {
    const hcClassBlock = tokensCss.slice(tokensCss.indexOf('html.hc,'), tokensCss.indexOf('@media (prefers-contrast: more)'));
    const hcMediaBlock = tokensCss.slice(tokensCss.indexOf('@media (prefers-contrast: more)'), tokensCss.indexOf('[data-density="compact"]'));

    for (const [label, block] of [
      ['html.hc', hcClassBlock],
      ['@media (prefers-contrast: more)', hcMediaBlock],
    ] as const) {
      expect(block, `${label} --v5b-gi-glass-rest`).toContain('--v5b-gi-glass-rest: 0;');
      expect(block, `${label} --v5b-gi-glass-hover`).toContain('--v5b-gi-glass-hover: 0.14;');
      expect(block, `${label} --v5b-gi-glass-press`).toContain('--v5b-gi-glass-press: 0.14;');
      expect(block, `${label} --v5b-gi-glass-selected`).toContain('--v5b-gi-glass-selected: 0.12;');
    }
  });

  it('guarantees WCAG AA >= 5.5:1 contrast for semantic --tone-* tokens in light, dark, and hc', () => {
    const rootBlock = tokensCss.slice(tokensCss.indexOf(':root {'), tokensCss.indexOf('html.dark'));
    const darkBlock = tokensCss.slice(tokensCss.indexOf('html.dark'), tokensCss.indexOf('html.hc'));
    const hcBlock = tokensCss.slice(tokensCss.indexOf('html.hc'), tokensCss.indexOf('[data-density="compact"]'));

    for (const [label, block] of [
      ['light', rootBlock],
      ['dark', darkBlock],
      ['hc', hcBlock],
    ] as const) {
      for (const tone of ['neutral', 'info', 'success', 'warning', 'danger']) {
        const bg = block.match(new RegExp(`--tone-${tone}-bg:\\s*(#[0-9a-f]{6})`, 'i'))?.[1];
        const fg = block.match(new RegExp(`--tone-${tone}-fg:\\s*(#[0-9a-f]{6})`, 'i'))?.[1];
        const border = block.match(new RegExp(`--tone-${tone}-border:\\s*(#[0-9a-f]{6})`, 'i'))?.[1];
        expect(bg, `${label} ${tone} bg`).toBeTruthy();
        expect(fg, `${label} ${tone} fg`).toBeTruthy();
        expect(border, `${label} ${tone} border`).toBeTruthy();
        expect(contrast(fg!, bg!), `${label} ${tone} contrast`).toBeGreaterThanOrEqual(5.5);
      }

      // v2.3 soft-destructive button & surface tokens
      const dBg = block.match(/--v5b-destructive-soft-bg:\s*(#[0-9a-f]{6})/i)?.[1];
      const dFg = block.match(/--v5b-destructive-soft-fg:\s*(#[0-9a-f]{6})/i)?.[1];
      const dHover = block.match(/--v5b-destructive-soft-hover:\s*(#[0-9a-f]{6})/i)?.[1];
      expect(dBg, `${label} destructive-soft bg`).toBeTruthy();
      expect(dFg, `${label} destructive-soft fg`).toBeTruthy();
      expect(dHover, `${label} destructive-soft hover`).toBeTruthy();
      expect(contrast(dFg!, dBg!), `${label} destructive-soft rest contrast`).toBeGreaterThanOrEqual(5.5);
      expect(contrast(dFg!, dHover!), `${label} destructive-soft hover contrast`).toBeGreaterThanOrEqual(5.5);
      for (const tok of ['--v5b-toolbar-bg', '--v5b-toolbar-border', '--v5b-segment-track-bg', '--v5b-segment-active-bg']) {
        expect(block, `${label} ${tok}`).toContain(`${tok}:`);
      }
    }
  });
});

describe('@avateam/design-kit UI-Kit v2.4 manifest', () => {
  it('exposes complete machine-readable UI-Kit v2.4 manifest including Switch and enterprise primitives', () => {
    expect(UI_KIT_VERSION).toBe('2.4.0');
    expect(UI_KIT_MANIFEST.version).toBe('2.4.0');
    expect(UI_KIT_MANIFEST.iconCount).toBe(GLASS_ICON_NAMES.length);
    for (const id of ['button', 'button-group', 'segmented-control', 'toolbar', 'banner', 'badge', 'switch', 'glass-icon']) {
      expect(findUiKitComponent(id), `missing manifest entry: ${id}`).toBeDefined();
    }
    const button = findUiKitComponent('button');
    expect(button?.variants).toContain('destructive-soft');

    const switchSpec = findUiKitComponent('switch');
    expect(switchSpec).toMatchObject({
      id: 'switch',
      name: 'Switch',
      category: 'form',
      uiDir: 'switch',
      importPath: '@/components/ui/switch',
      exports: ['Switch'],
      sizes: ['sm', 'default'],
      since: '2.4.0',
    });
  });
});
