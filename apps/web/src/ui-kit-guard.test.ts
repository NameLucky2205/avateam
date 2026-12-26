import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { UI_KIT_MANIFEST } from '@avateam/design-kit';

const srcDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(srcDir, '../../..');

function walkVueFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkVueFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.vue')) out.push(full);
  }
  return out;
}

function sliceBetween(src: string, startMarker: string, endMarker: string): string {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a + startMarker.length);
  if (a < 0 || b < 0) throw new Error(`Не найден блок ${startMarker} … ${endMarker}`);
  return src.slice(a, b);
}

/**
 * Храповик (ratchet) самодельных <button> по модулям apps/web/src/.
 * Правило UI-Kit-First (docs/agent/ui-kit.md): все модули переведены на DS <Button>,
 * потолок по умолчанию = 0 — ни один экран не может добавлять сырые <button>.
 */
const RAW_BUTTON_CEILING: Readonly<Record<string, number>> = {};

describe('UI-Kit-First guardrails (docs/agent/ui-kit.md)', () => {
  it('верхняя панель App.vue показывает значки GlassIcon без скрытия до 1680px/2xl и без обрезки фокуса split-вкладок', () => {
    const appVue = readFileSync(join(srcDir, 'App.vue'), 'utf8');
    const navStart = appVue.indexOf('ref="navBarRef"');
    const navEnd = appVue.indexOf('</nav>', navStart);
    const nav = appVue.slice(navStart, navEnd);

    expect(nav).toContain('<GlassIcon');
    expect(nav).not.toContain('min-[1680px]:inline-flex');
    expect(nav).not.toContain('2xl:inline-flex');
    expect(appVue).toContain('has-[:focus-visible]:focus-ring-inset');
    expect(appVue).toContain('border-[var(--v5b-selected-border)] bg-[var(--v5b-selected-bg)] text-text-accent');
  });

  it('@theme inline в index.css регистрирует все surface- и text-accent-токены, используемые в Button и App.vue', () => {
    const indexCss = readFileSync(join(srcDir, 'index.css'), 'utf8');
    const themeBlock = sliceBetween(indexCss, '@theme inline {', '@utility state-hover');

    for (const token of [
      '--color-surface-card: var(--surface-card);',
      '--color-surface-subtle: var(--surface-subtle);',
      '--color-surface-hover: var(--surface-hover);',
      '--color-surface-selected: var(--surface-selected);',
      '--color-text-accent: var(--text-accent);',
    ]) {
      expect(themeBlock, token).toContain(token);
    }

    // focus-ring и focus-ring-inset рисуются через outline, чтобы не затираться box-shadow у TabsTrigger / invalid-field.
    const focusBlock = sliceBetween(indexCss, '@utility focus-ring {', '@utility focus-ring-field');
    expect(focusBlock).toContain('outline: var(--focus-width) solid var(--control-focus-ring);');
    expect(focusBlock).toContain('@utility focus-ring-inset {');
    expect(focusBlock).toContain('outline-offset: calc(-1 * var(--focus-width));');
  });

  it('пакет @avateam/design-kit задаёт токены Selected и Focus во всех 3 темах (Light, Dark, High Contrast) и включает подсветку иконок для data-selected / aria-pressed', () => {
    const tokensCss = readFileSync(join(repoRoot, 'packages/design-kit/styles/tokens.css'), 'utf8');
    const lightBlock = sliceBetween(tokensCss, ':root {', 'html.dark,');
    const darkBlock = sliceBetween(tokensCss, 'html.dark,', 'html.hc,');
    const hcBlock = sliceBetween(tokensCss, 'html.hc,', '[data-density="compact"]');

    for (const [name, block] of [['Light', lightBlock], ['Dark', darkBlock], ['High Contrast', hcBlock]] as const) {
      expect(block, `${name}: --v5b-selected-bg`).toContain('--v5b-selected-bg:');
      expect(block, `${name}: --v5b-selected-border`).toContain('--v5b-selected-border:');
      expect(block, `${name}: --v5b-focus-ring`).toContain('--v5b-focus-ring:');
      expect(block, `${name}: --v5b-toolbar-bg`).toContain('--v5b-toolbar-bg:');
      expect(block, `${name}: --v5b-toolbar-border`).toContain('--v5b-toolbar-border:');
      expect(block, `${name}: --v5b-segment-track-bg`).toContain('--v5b-segment-track-bg:');
      expect(block, `${name}: --v5b-segment-active-bg`).toContain('--v5b-segment-active-bg:');
      expect(block, `${name}: --v5b-destructive-soft-bg`).toContain('--v5b-destructive-soft-bg:');
      expect(block, `${name}: --v5b-destructive-soft-fg`).toContain('--v5b-destructive-soft-fg:');
      expect(block, `${name}: --v5b-destructive-soft-border`).toContain('--v5b-destructive-soft-border:');
    }
    expect(tokensCss).toContain('[data-selected="true"]');
    expect(tokensCss).toContain('[aria-pressed="true"]');
  });

  it('реестр UI_KIT_MANIFEST из @avateam/design-kit синхронизирован 1-в-1 с каталогами apps/web/src/components/ui/', () => {
    const uiRoot = join(srcDir, 'components/ui');
    const actualDirs = readdirSync(uiRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    const manifestDirs = UI_KIT_MANIFEST.components
      .map((c) => c.uiDir)
      .filter((d): d is string => d !== null)
      .sort();

    expect(
      manifestDirs,
      'Обновите packages/design-kit/src/manifest.ts при добавлении или удалении примитива в apps/web/src/components/ui/.',
    ).toEqual(actualDirs);

    // Проверяем, что каждый заявленный в манифесте экспорт реально существует в index.ts примитива.
    for (const spec of UI_KIT_MANIFEST.components) {
      if (!spec.uiDir) continue;
      const indexSource = readFileSync(join(uiRoot, spec.uiDir, 'index.ts'), 'utf8');
      for (const symbol of spec.exports) {
        const exportPattern = new RegExp(`\\b(as\\s+${symbol}|const\\s+${symbol}|function\\s+${symbol}|class\\s+${symbol}|${symbol}\\s*[,}])`);
        expect(
          indexSource,
          `UI_KIT_MANIFEST (${spec.id}) перечисляет отсутствующий экспорт «${symbol}» в components/ui/${spec.uiDir}/index.ts`,
        ).toMatch(exportPattern);
      }
    }
  });

  it('не добавляет новые самодельные <button> и динамические :is="... \'button\'" сверх храповика (новые кнопки — только через UI-Kit <Button>)', () => {
    const actual: Record<string, number> = {};
    const dynamicBtnPattern = /:is="[^"]*['"]button['"][^"]*"/g;
    for (const file of walkVueFiles(srcDir)) {
      const parts = relative(srcDir, file).split('/');
      const bucket = parts.length > 1 ? parts[0]! : '_root';
      const content = readFileSync(file, 'utf8');
      const staticCount = (content.match(/<button\b/g) ?? []).length;
      const dynamicCount = (content.match(dynamicBtnPattern) ?? []).length;
      const count = staticCount + dynamicCount;
      if (count > 0) actual[bucket] = (actual[bucket] ?? 0) + count;
    }

    const violations: string[] = [];
    for (const [bucket, count] of Object.entries(actual)) {
      const ceiling = RAW_BUTTON_CEILING[bucket] ?? 0;
      if (count > ceiling) {
        violations.push(`${bucket}: ${count} > лимит ${ceiling} (+${count - ceiling} новых сырых <button>)`);
      }
    }
    expect(
      violations,
      'Обнаружены новые самодельные <button>. Используйте <Button> из @/components/ui/button или сначала расширьте UI-Kit (см. docs/agent/ui-kit.md).',
    ).toEqual([]);
  });
});
