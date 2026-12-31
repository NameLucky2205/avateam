import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { UI_KIT_MANIFEST } from '@avateam/design-kit';

const srcDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(srcDir, '../../..');

function walkFiles(dir: string, extensions: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, extensions));
    else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function walkVueFiles(dir: string): string[] {
  return walkFiles(dir, ['.vue']);
}

function walkProdCodeFiles(dir: string): string[] {
  return walkFiles(dir, ['.vue', '.ts']).filter(
    (file) => !file.endsWith('.test.ts') && !file.endsWith('.spec.ts'),
  );
}

function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function checkModuleRatchet(
  files: readonly string[],
  pattern: RegExp,
  ceilings: Readonly<Record<string, number>>,
  label: string,
): string[] {
  const actual: Record<string, number> = {};
  for (const file of files) {
    const parts = relative(srcDir, file).split('/');
    const bucket = parts.length > 1 ? parts[0]! : '_root';
    const content = stripComments(readFileSync(file, 'utf8'));
    const count = (content.match(pattern) ?? []).length;
    if (count > 0) actual[bucket] = (actual[bucket] ?? 0) + count;
  }

  const violations: string[] = [];
  for (const [bucket, count] of Object.entries(actual)) {
    const ceiling = ceilings[bucket] ?? 0;
    if (count > ceiling) {
      violations.push(`${bucket}: ${count} > лимит ${ceiling} (+${count - ceiling} новых ${label})`);
    }
  }
  return violations;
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

/**
 * Храповик legacy `bg-destructive/(1..49)` — все экраны переведены на
 * `<Banner tone="danger">`, `<Badge variant="soft-danger">`, `variant="destructive-soft"`
 * и токены `--tone-danger-*` / `--v5b-destructive-soft-*`. Потолок = 0.
 */
const BG_DESTRUCTIVE_SOFT_CEILING: Readonly<Record<string, number>> = {};

/**
 * Храповик нативных `<select>` — все экраны переведены на DS `@/components/ui/select`
 * (или Popover+Checkbox для множественного выбора). Потолок = 0.
 */
const RAW_SELECT_CEILING: Readonly<Record<string, number>> = {};

/**
 * Храповик мелкого текста `< 12px` (`text-[1px]`..`text-[11px]`) — минимальный размер
 * текста UI-Kit v2.4 — `text-xs` (12px). Потолок = 0.
 */
const TINY_TEXT_CEILING: Readonly<Record<string, number>> = {};

/**
 * Храповик сырой палитры Tailwind (`bg-amber-500`, `text-slate-600` и т. д.) в `.vue` и `.ts`
 * вне `components/ui/`, `components/icons/`, `ui-kit/`, `holidays/`. Потолок = 0.
 */
const RAW_TAILWIND_PALETTE_CEILING: Readonly<Record<string, number>> = {};

/**
 * Храповик самодельных `role="switch"` вне `components/ui/switch/` — все переключатели
 * переведены на DS `<Switch>` (`@/components/ui/switch`). Потолок = 0.
 */
const RAW_SWITCH_CEILING: Readonly<Record<string, number>> = {};

/**
 * Разрешённые файлы с неиконочной `<svg>`-графикой (диаграммы, графики, карта, логотип,
 * сезонное оформление). Любой новый `<svg>` вне этого списка запрещён — используйте `<GlassIcon>`.
 */
const RAW_SVG_ALLOWLIST = new Set<string>([
  'GanttView.vue',
  'LoginView.vue',
  'components/brand/AppLogo.vue',
  'dev/DevCumulativeFlow.vue',
  'dev/DevSprintPanel.vue',
  'documents/WorkflowHome.vue',
  'holidays/HolidayBadge.vue',
  'holidays/HolidayEffects.vue',
  'holidays/HolidayLandscape.vue',
  'holidays/HolidayLoader.vue',
  'holidays/WinterLights.vue',
  'records/CompanyGraph.vue',
  'reports/ReportBuilder.vue',
  'reports/ReportChart.vue',
]);

/** Храповик сырых `<textarea>` вне `components/ui/` — новые поля только через `<Textarea>`. */
const RAW_TEXTAREA_CEILING: Readonly<Record<string, number>> = {
  admin: 1,
  calendar: 3,
  crm: 1,
  dev: 15,
  documents: 4,
  finance: 2,
  mail: 2,
  profile: 1,
  records: 3,
  settings: 2,
  tasks: 1,
};

/** Храповик сырых текстовых `<input>` вне `components/ui/` — новые поля только через `<Input>`. */
const RAW_TEXT_INPUT_CEILING: Readonly<Record<string, number>> = {
  _root: 4,
  calendar: 2,
  constructors: 2,
  contracts: 3,
  dev: 56,
  documents: 23,
  finance: 12,
  mail: 22,
  records: 17,
  reports: 1,
  settings: 14,
  tasks: 2,
  time: 5,
};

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

  it('не использует нативные диалоги браузера (confirm / alert / prompt) — подтверждения идут только через GlobalConfirmDialog (confirmAction / openPromptDialog)', () => {
    const nativeDialogPattern =
      /\b(?:window|globalThis|self)\.(?:confirm|alert|prompt)\s*\(|(?<!function\s+)(?<!\.)\b(?:confirm|alert|prompt)\s*\(/g;
    const violations: string[] = [];

    for (const file of walkProdCodeFiles(srcDir)) {
      const rel = relative(srcDir, file);
      if (rel === 'components/GlobalConfirmDialog.vue') continue;
      const cleaned = stripComments(readFileSync(file, 'utf8'));
      for (const match of cleaned.matchAll(nativeDialogPattern)) {
        violations.push(`${rel}: ${match[0].trim()}`);
      }
    }

    expect(
      violations,
      'Запрещены нативные window.confirm/alert/prompt. Используйте confirmAction (@/lib/action-help) или openPromptDialog (@/lib/confirm-dialog).',
    ).toEqual([]);
  });

  it('все Reka *Trigger вне components/ui/ используют as-child (без вложенных интерактивных <button>)', () => {
    const triggerWithoutAsChild =
      /<(?:DropdownMenuTrigger|PopoverTrigger|TooltipTrigger|ContextMenuTrigger)\b(?![^>]*\bas-child\b)/g;
    const violations: string[] = [];

    for (const file of walkVueFiles(srcDir)) {
      const rel = relative(srcDir, file);
      if (rel.startsWith('components/ui/')) continue;
      const cleaned = readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
      for (const match of cleaned.matchAll(triggerWithoutAsChild)) {
        violations.push(`${rel}: ${match[0]}`);
      }
    }

    expect(
      violations,
      'Каждый DropdownMenuTrigger / PopoverTrigger / TooltipTrigger / ContextMenuTrigger вне components/ui/ обязан иметь атрибут as-child.',
    ).toEqual([]);
  });

  it('не добавляет новые `bg-destructive/(1..49)` сверх храповика (потолок = 0)', () => {
    const violations = checkModuleRatchet(
      walkProdCodeFiles(srcDir).filter((f) => !relative(srcDir, f).startsWith('components/ui/')),
      /bg-destructive\/(?:[1-9]|[1-4][0-9])\b/g,
      BG_DESTRUCTIVE_SOFT_CEILING,
      'bg-destructive/1..49',
    );
    expect(
      violations,
      'Запрещено добавлять bg-destructive/1..49. Используйте <Banner tone="danger">, <Badge variant="soft-danger">, variant="destructive-soft" или токены --tone-danger-*.',
    ).toEqual([]);
  });

  it('не добавляет новые нативные `<select>` сверх храповика (потолок = 0)', () => {
    const violations = checkModuleRatchet(
      walkVueFiles(srcDir).filter((f) => !relative(srcDir, f).startsWith('components/ui/')),
      /<select\b/g,
      RAW_SELECT_CEILING,
      'нативных <select>',
    );
    expect(
      violations,
      'Запрещено добавлять нативные <select>. Используйте <Select> из @/components/ui/select.',
    ).toEqual([]);
  });

  it('не добавляет новый мелкий текст `< 12px` (`text-[1..11px]`) сверх храповика (потолок = 0)', () => {
    const violations = checkModuleRatchet(
      walkProdCodeFiles(srcDir).filter((f) => !relative(srcDir, f).startsWith('components/ui/')),
      /text-\[(?:[1-9]|1[01])px\]/g,
      TINY_TEXT_CEILING,
      'text-[<12px]',
    );
    expect(
      violations,
      'Запрещено добавлять текст мельче 12px. Используйте минимум text-xs (12px).',
    ).toEqual([]);
  });

  it('не использует сырую палитру Tailwind вне UI-Kit/сезонного оформления (потолок = 0)', () => {
    const files = walkProdCodeFiles(srcDir).filter((f) => {
      const rel = relative(srcDir, f);
      return !rel.startsWith('components/ui/')
        && !rel.startsWith('components/icons/')
        && !rel.startsWith('ui-kit/')
        && !rel.startsWith('holidays/');
    });
    const violations = checkModuleRatchet(
      files,
      /\b(?:bg|text|border|ring|from|to|via|divide|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g,
      RAW_TAILWIND_PALETTE_CEILING,
      'сырых классов палитры Tailwind',
    );
    expect(
      violations,
      'Запрещены сырые цвета палитры Tailwind (amber-500, slate-600 и т. п.). Используйте семантические токены --tone-* / --status-* / bg-muted / text-muted-foreground.',
    ).toEqual([]);
  });

  it('не использует самодельные `role="switch"` вне components/ui/switch/ (потолок = 0)', () => {
    const files = walkVueFiles(srcDir).filter((f) => !relative(srcDir, f).startsWith('components/ui/switch/'));
    const violations = checkModuleRatchet(
      files,
      /role=["']switch["']/g,
      RAW_SWITCH_CEILING,
      'самодельных role="switch"',
    );
    expect(
      violations,
      'Запрещены самодельные переключатели role="switch". Используйте <Switch> из @/components/ui/switch.',
    ).toEqual([]);
  });

  it('не добавляет новые встроенные `<svg>` вне разрешённого списка графиков/логотипа/праздников (иконки — только <GlassIcon>)', () => {
    const violations: string[] = [];
    for (const file of walkVueFiles(srcDir)) {
      const rel = relative(srcDir, file);
      if (rel.startsWith('components/ui/') || rel.startsWith('components/icons/') || RAW_SVG_ALLOWLIST.has(rel)) {
        continue;
      }
      const cleaned = stripComments(readFileSync(file, 'utf8'));
      const count = (cleaned.match(/<svg\b/g) ?? []).length;
      if (count > 0) violations.push(`${rel}: ${count} встроенных <svg>`);
    }
    expect(
      violations,
      'Запрещены встроенные <svg>-иконки. Используйте <GlassIcon> из @/components/icons (@avateam/design-kit).',
    ).toEqual([]);
  });

  it('не содержит правил `font-size: < 12px` в CSS-файлах apps/web/src/', () => {
    const violations: string[] = [];
    for (const file of walkFiles(srcDir, ['.css'])) {
      const rel = relative(srcDir, file);
      const cleaned = stripComments(readFileSync(file, 'utf8'));
      const matches = cleaned.match(/font-size\s*:\s*(?:[1-9]|1[01])px\b/g);
      if (matches?.length) violations.push(`${rel}: ${matches.join(', ')}`);
    }
    expect(
      violations,
      'Минимальный размер текста UI-Kit v2.4 — 12px (нельзя задавать font-size: 1px..11px в CSS).',
    ).toEqual([]);
  });

  it('не добавляет новые сырые `<textarea>` и текстовые `<input>` сверх храповика', () => {
    const nonUiVue = walkVueFiles(srcDir).filter((f) => !relative(srcDir, f).startsWith('components/ui/'));
    const textareaViolations = checkModuleRatchet(nonUiVue, /<textarea\b/g, RAW_TEXTAREA_CEILING, 'сырых <textarea>');
    const inputViolations = checkModuleRatchet(
      nonUiVue,
      /<input\b(?![^>]*type=["'](?:checkbox|radio|file|hidden|color|range)["'])/g,
      RAW_TEXT_INPUT_CEILING,
      'сырых текстовых <input>',
    );
    expect(textareaViolations, 'Новые многострочные поля — только через <Textarea> из @/components/ui/textarea.').toEqual([]);
    expect(inputViolations, 'Новые текстовые поля — только через <Input> из @/components/ui/input.').toEqual([]);
  });

  it('поддерживает паритет High Contrast (границы >=3:1, V5-B glass press/selected) и синхронизацию пользовательских акцентов', () => {
    const indexCss = readFileSync(join(srcDir, 'index.css'), 'utf8');
    const tokensCss = readFileSync(join(repoRoot, 'packages/design-kit/styles/tokens.css'), 'utf8');
    const colorSchemeTs = readFileSync(join(srcDir, 'color-scheme.ts'), 'utf8');

    expect(indexCss).toContain('--ds-raw-high-contrast-border-subtle: #595d66;');
    expect(indexCss).toContain('--ds-raw-high-contrast-depth-border-card: #3f434a;');
    expect(tokensCss).toContain('--v5b-gi-glass-press: 0.14;');
    expect(tokensCss).toContain('--v5b-gi-glass-selected: 0.12;');
    expect(colorSchemeTs).toContain("'--v5b-selected-bg'");
    expect(colorSchemeTs).toContain("'--v5b-selected-border'");
  });
});
