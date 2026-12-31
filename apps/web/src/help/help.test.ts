// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App, type Component } from 'vue';
import { setDefaultLocale, setLocaleProvider, type Locale } from '@avateam/shared';
import { SECTION_ORDER } from '../whats-new/whats-new-view';
import type { ChangelogHistory, WhatsNewEntry } from '../api';
import {
  HELP_CATEGORY_ORDER_EN,
  HELP_DEMO_IDS,
  filterAccessibleHelp,
  groupHelpByCategory,
  parseHelpArticle,
  parseInlines,
  recentUpdatesForSection,
  resolveContextArticleSlug,
  searchHelpArticles,
  toCanonicalChangelogSection,
  type HelpDemoId,
  type HelpInline,
} from './help-parser';
import {
  ALL_HELP_ARTICLES,
  ALL_HELP_ARTICLES_EN,
  getHelpArticles,
  loadHelpChangelog,
  resetHelpChangelogCache,
} from './help-catalog';
import HelpCenterView from './HelpCenterView.vue';
import HelpDrawer from './HelpDrawer.vue';
import HelpInteractiveDemo from './demos/HelpInteractiveDemo.vue';

const { mockHistory, mockUser, mockToken, sheetContentProps } = vi.hoisted(() => ({
  mockHistory: vi.fn(),
  mockUser: { value: { id: 1, role: 'owner', isStaff: true } as { id: number; role: string; isStaff: boolean } | null },
  mockToken: { value: 'tok-user-1' as string | null },
  sheetContentProps: { last: null as Record<string, unknown> | null },
}));

vi.mock('../api', () => ({
  api: {
    changelog: {
      history: (...args: unknown[]) => mockHistory(...args),
    },
  },
}));

vi.mock('../auth', () => ({
  currentUser: mockUser,
  token: mockToken,
}));

vi.mock('@/components/ui/sheet', () => {
  const Sheet = defineComponent({
    props: { open: Boolean },
    emits: ['update:open'],
    setup(props, { slots }) {
      return () => (props.open === false ? null : h('div', { 'data-mock-sheet': '' }, slots.default?.()));
    },
  });
  const SheetContent = defineComponent({
    props: {
      side: { type: String, default: 'right' },
      showClose: { type: Boolean, default: true },
      description: { type: String, default: '' },
    },
    setup(props, { slots, attrs }) {
      sheetContentProps.last = { side: props.side, showClose: props.showClose, description: props.description };
      return () => h('div', { ...attrs, 'data-show-close': String(props.showClose) }, slots.default?.());
    },
  });
  const SheetTitle = defineComponent({
    setup(_, { slots, attrs }) {
      return () => h('div', attrs, slots.default?.());
    },
  });
  return { Sheet, SheetContent, SheetTitle };
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await nextTick();
  }
};

const mkEntry = (slug: string, section: string, kind: 'new' | 'fix', text: string, version: string | null): WhatsNewEntry => ({
  slug,
  section,
  kind,
  text,
  deployedAt: '2026-12-10T10:00:00Z',
  version,
});

let mountedApp: App | null = null;
afterEach(() => {
  mountedApp?.unmount();
  mountedApp = null;
  document.body.innerHTML = '';
  setLocaleProvider(null);
  setDefaultLocale('ru');
});

async function mountComp(comp: Component, props: Record<string, unknown>): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.append(host);
  mountedApp = createApp(comp, props);
  mountedApp.mount(host);
  await flush();
  return host;
}

describe('help/*.md каталог и парсер', () => {
  it('загружает все 14 системных статей с валидной шапкой, уникальными slug, валидными related, changelog и без сырых бэктиков', () => {
    expect(ALL_HELP_ARTICLES.length).toBeGreaterThanOrEqual(14);
    expect(ALL_HELP_ARTICLES.some((a) => a.slug === 'readme')).toBe(false);

    const checkInlines = (slug: string, inlines: readonly HelpInline[]) => {
      for (const tok of inlines) {
        if (tok.type !== 'code') {
          expect(tok.value, `${slug}: неразобранный бэктик в «${tok.value}»`).not.toContain('`');
        }
      }
    };

    const slugs = new Set<string>();
    for (const art of ALL_HELP_ARTICLES) {
      expect(slugs.has(art.slug), `дублирующийся slug: ${art.slug}`).toBe(false);
      slugs.add(art.slug);
      expect(art.blocks.length, `${art.slug}: пустое содержимое`).toBeGreaterThan(0);
      expect(art.blocks.some((b) => b.type === 'demo'), `${art.slug}: отсутствует интерактивный мини-экран :::demo`).toBe(true);
      if (art.changelog) {
        expect(SECTION_ORDER, `${art.slug}: неизвестный раздел changelog «${art.changelog}»`).toContain(art.changelog);
      }
      for (const hItem of art.headings) {
        expect(hItem.text, `${art.slug}: сырой бэктик в заголовке «${hItem.text}»`).not.toContain('`');
      }
      for (const block of art.blocks) {
        if (block.type === 'paragraph' || block.type === 'callout') checkInlines(art.slug, block.inlines);
        if (block.type === 'list') block.items.forEach((it) => checkInlines(art.slug, it));
        if (block.type === 'table') {
          block.headers.forEach((cell) => checkInlines(art.slug, cell));
          block.rows.forEach((r) => r.forEach((cell) => checkInlines(art.slug, cell)));
        }
      }
    }

    for (const art of ALL_HELP_ARTICLES) {
      for (const rel of art.related) {
        expect(slugs.has(rel), `${art.slug}: битая related-ссылка «${rel}»`).toBe(true);
      }
    }
  });

  it('разбирает заголовки, списки, Banner-врезки, таблицы и инлайны без v-html', () => {
    const parsed = parseHelpArticle('sample.md', `---
slug: sample
title: Пример
category: Основы
order: 1
icon: info
summary: Краткое описание
keywords: тест, клавиша
---

## Первый шаг

1. Нажмите **Создать** или \`F1\`.
2. Выберите пункт.

> [!WARNING]
> Действие нельзя отменить.

| Клавиша | Действие |
|---|---|
| \`F1\` | Справка |
`);
    expect(parsed.headings).toEqual([{ id: 'первый-шаг', text: 'Первый шаг' }]);
    expect(parsed.blocks.map((b) => b.type)).toEqual(['heading', 'list', 'callout', 'table']);
    expect(parseInlines('Нажмите **ОК** и `Esc`')).toEqual([
      { type: 'text', value: 'Нажмите ' },
      { type: 'strong', value: 'ОК' },
      { type: 'text', value: ' и ' },
      { type: 'code', value: 'Esc' },
    ]);
  });

  it('подбирает контекстную статью по текущему экрану Team ERP и откатывается к getting-started', () => {
    expect(resolveContextArticleSlug('mail', ALL_HELP_ARTICLES)).toBe('mail');
    expect(resolveContextArticleSlug('type:task', ALL_HELP_ARTICLES)).toBe('tasks');
    expect(resolveContextArticleSlug('type:deal', ALL_HELP_ARTICLES)).toBe('crm');
    expect(resolveContextArticleSlug('documents', ALL_HELP_ARTICLES)).toBe('documents');
    expect(resolveContextArticleSlug('dev', ALL_HELP_ARTICLES)).toBe('dev');
    expect(resolveContextArticleSlug('settings', ALL_HELP_ARTICLES)).toBe('settings');
    expect(resolveContextArticleSlug('unknown-screen', ALL_HELP_ARTICLES)).toBe('getting-started');
  });

  it('скрывает закрытые по правам разделы и вычищает ссылки на них из related', () => {
    const restricted = filterAccessibleHelp(ALL_HELP_ARTICLES, (s) => s !== 'finance' && s !== 'dev');
    expect(restricted.some((a) => a.slug === 'finance')).toBe(false);
    expect(restricted.some((a) => a.slug === 'dev')).toBe(false);
    for (const a of restricted) {
      expect(a.related).not.toContain('finance');
      expect(a.related).not.toContain('dev');
    }
    const groups = groupHelpByCategory(restricted);
    expect(groups[0]?.category).toBe('Основы');
  });

  it('ищет по заголовкам, ключевым словам и тексту с ранжированием', () => {
    const hitsSla = searchHelpArticles(ALL_HELP_ARTICLES, 'sla');
    expect(hitsSla[0]?.article.slug).toBe('tickets');

    const hits1c = searchHelpArticles(ALL_HELP_ARTICLES, '1с');
    expect(hits1c.some((h) => h.article.slug === 'finance')).toBe(true);

    const hitsKeys = searchHelpArticles(ALL_HELP_ARTICLES, 'горячие клавиши');
    expect(hitsKeys[0]?.article.slug).toBe('shortcuts');
  });

  it('подбирает последние обновления раздела из ChangelogHistory (pending раньше прошлых релизов)', () => {
    const history: ChangelogHistory = {
      current: { version: '0.0.5', releasedAt: '2026-12-01T00:00:00Z' },
      pending: [mkEntry('p1', 'Почта', 'new', 'Новая полка', null)],
      releases: [
        {
          version: '0.0.5',
          releasedAt: '2026-12-01T00:00:00Z',
          entries: [
            mkEntry('r1', 'Почта', 'fix', 'Поправили спам', '0.0.5'),
            mkEntry('r2', 'Финансы', 'new', 'Чужой раздел', '0.0.5'),
          ],
        },
      ],
    };
    const updates = recentUpdatesForSection(history, 'Почта', 4);
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({ versionLabel: 'Обновление', entry: { slug: 'p1' } });
    expect(updates[1]).toMatchObject({ versionLabel: 'v0.0.5', entry: { slug: 'r1' } });
  });

  it('изолирует кэш changelog между разными сессиями и повторяет запрос после ошибки', async () => {
    resetHelpChangelogCache();
    mockHistory.mockReset();
    mockUser.value = { id: 1, role: 'owner', isStaff: true };
    mockToken.value = 'tok-owner';

    // Ошибка не отравляет кэш
    mockHistory.mockRejectedValueOnce(new Error('network'));
    expect(await loadHelpChangelog()).toBeNull();

    const ownerHist: ChangelogHistory = {
      current: { version: '0.0.5', releasedAt: '2026-12-01T00:00:00Z' },
      pending: [mkEntry('fin-only', 'Финансы', 'new', 'Только владельцу', null)],
      releases: [],
    };
    const memberHist: ChangelogHistory = {
      current: { version: '0.0.5', releasedAt: '2026-12-01T00:00:00Z' },
      pending: [],
      releases: [],
    };
    mockHistory.mockResolvedValueOnce(ownerHist).mockResolvedValueOnce(memberHist);

    expect(await loadHelpChangelog()).toEqual(ownerHist);
    expect(await loadHelpChangelog()).toEqual(ownerHist);
    expect(mockHistory).toHaveBeenCalledTimes(2);

    // Смена пользователя (SPA logout → login): кэш владельца не отдаётся сотруднику
    mockUser.value = { id: 2, role: 'member', isStaff: true };
    mockToken.value = 'tok-member';
    expect(await loadHelpChangelog()).toEqual(memberHist);
    expect(mockHistory).toHaveBeenCalledTimes(3);
  });
});

describe('HelpDrawer и HelpCenterView', () => {
  beforeEach(() => {
    resetHelpChangelogCache();
    mockUser.value = { id: 1, role: 'owner', isStaff: true };
    mockToken.value = 'tok-user-1';
    sheetContentProps.last = null;
    mockHistory.mockReset();
    mockHistory.mockResolvedValue({
      current: { version: '0.0.5', releasedAt: '2026-12-01T00:00:00Z' },
      pending: [mkEntry('mail-hold', 'Почта', 'new', 'Отправка ждёт 30 секунд.', null)],
      releases: [],
    } satisfies ChangelogHistory);
  });

  it('HelpDrawer открывает статью текущего раздела, отключает встроенный X у SheetContent, сбрасывает поиск при смене вкладки и разворачивается', async () => {
    const expanded: string[] = [];
    const host = await mountComp(HelpDrawer, {
      open: true,
      screenKey: 'mail',
      isSectionOpen: () => true,
      canOpenKnowledge: true,
      canOpenAi: true,
      onExpand: (slug: string) => expanded.push(slug),
    });

    expect(sheetContentProps.last?.showClose).toBe(false);
    expect(host.querySelector('[data-test="help-drawer"]')).not.toBeNull();
    expect(host.querySelector('[data-help-article="mail"]')).not.toBeNull();
    expect(host.textContent).toContain('Почта, полки и правила');
    expect(host.textContent).toContain('Отправка ждёт 30 секунд.');

    // Пустой поиск + переключение вкладки «Все темы» очищает запрос и показывает каталог
    const searchInput = host.querySelector<HTMLInputElement>('[data-test="help-drawer-search"]');
    searchInput!.value = 'несуществующийзапрос123';
    searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(host.querySelector('[data-test="help-drawer-show-all"]')).not.toBeNull();

    const allTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
      b.textContent?.includes('Все темы'),
    );
    expect(allTab).toBeDefined();
    allTab!.click();
    await flush();
    expect(host.querySelector('[data-test="help-drawer-catalog"]')).not.toBeNull();

    const expandBtn = host.querySelector<HTMLButtonElement>('[data-test="help-drawer-expand"]');
    expect(expandBtn).not.toBeNull();
    expandBtn!.click();
    await flush();
    expect(expanded).toEqual(['mail']);
  });

  it('HelpCenterView фильтрует разделы и кнопку «Открыть раздел» по правам, поддерживает отложенную загрузку прав для initialTopic', async () => {
    const financeAllowed = ref(false);
    const topics: string[] = [];

    const Wrapper = defineComponent({
      setup() {
        return () =>
          h(HelpCenterView, {
            initialTopic: 'finance',
            isSectionOpen: (s: string) => (s === 'finance' ? financeAllowed.value : true),
            canOpenScreen: (s: string) => s !== 'overview',
            canOpenKnowledge: true,
            canOpenAi: false,
            onTopicChange: (slug: string) => topics.push(slug),
          });
      },
    });

    const host = await mountComp(Wrapper, {});

    // Пока canFinance ещё не пришёл — показываем getting-started, без вложенного <main>, и скрываем закрытую кнопку «Открыть раздел»
    expect(host.querySelector('main')).toBeNull();
    expect(host.querySelector('[data-help-article="getting-started"]')).not.toBeNull();
    expect(host.querySelector('[data-test="help-nav-finance"]')).toBeNull();
    expect(host.querySelector('[data-test="help-go-knowledge"]')).not.toBeNull();
    expect(host.querySelector('[data-test="help-go-ai"]')).toBeNull();

    // Права на финансы пришли с /auth/me → автоматически открывается запрошенный topic=finance
    financeAllowed.value = true;
    await flush();
    expect(host.querySelector('[data-help-article="finance"]')).not.toBeNull();

    // Клик по другой теме и поиск
    const shortcutsNav = host.querySelector<HTMLButtonElement>('[data-test="help-nav-shortcuts"]');
    expect(shortcutsNav).not.toBeNull();
    shortcutsNav!.click();
    await flush();
    expect(host.querySelector('[data-help-article="shortcuts"]')).not.toBeNull();
    expect(topics).toEqual(['shortcuts']);

    const searchInput = host.querySelector<HTMLInputElement>('[data-test="help-center-search"]');
    searchInput!.value = 'sla';
    searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(host.querySelector('[data-test="help-center-search-results"]')?.textContent).toContain('Обращения, очередь и SLA');
  });

  it('интерактивный мини-экран в статье реагирует на клики и пишет живой журнал событий системы', async () => {
    const host = await mountComp(HelpCenterView, {
      initialTopic: 'mail',
      isSectionOpen: () => true,
      canOpenScreen: () => true,
    });

    expect(host.querySelector('[data-test="help-interactive-demo"]')).not.toBeNull();
    const sendBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Отправить письмо'),
    );
    expect(sendBtn).toBeDefined();
    sendBtn!.click();
    await flush();

    expect(host.querySelector('[data-test="help-demo-events"]')?.textContent).toContain('Письмо поставлено в отложенную отправку');

    const cancelBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Отменить отправку'),
    );
    expect(cancelBtn).toBeDefined();
    cancelBtn!.click();
    await flush();

    expect(host.querySelector('[data-test="help-demo-events"]')?.textContent).toContain('Отправка остановлена');

    // Переключение на другую тему полностью сбрасывает журнал событий и состояние мини-экрана
    const tasksNav = host.querySelector<HTMLButtonElement>('[data-test="help-nav-tasks"]');
    expect(tasksNav).not.toBeNull();
    tasksNav!.click();
    await flush();
    expect(host.querySelector('[data-test="help-demo-events"]')?.textContent).not.toContain('Отправка остановлена');

    // Переключение «Список ↔ Доска» в задачах рендерит живую канбан-доску и пишет событие
    const boardTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
      b.textContent?.includes('Доска'),
    );
    expect(boardTab).toBeDefined();
    boardTab!.click();
    await flush();
    expect(host.textContent).toContain('Включён вид «Доска (Канбан)»');
    expect(host.textContent).toContain('В работе');
  });

  it('каскадное закрытие задачи в демо tasks переводит ЗАД-114 в «Готово» в списке и на доске и не повторяет предупреждение о 2 подзадачах (#708)', async () => {
    const host = await mountComp(HelpInteractiveDemo, { demoId: 'tasks' });

    const taskRow = () => host.querySelector<HTMLElement>('[data-task-id="t1"]');
    expect(taskRow()?.dataset.taskStatus).toBe('in_progress');
    expect(taskRow()?.textContent).toContain('ЗАД-114');
    expect(taskRow()?.textContent).toContain('В работе');

    // Шаг 1: нажимаем «Закрыть с подзадачами» — появляется предупреждение о 2 подзадачах
    host.querySelector<HTMLButtonElement>('[data-test="help-demo-cascade-trigger"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="help-demo-cascade-banner"]')?.textContent).toContain('У задачи ЗАД-114 ещё 2 открытые подзадачи');

    // Шаг 2: нажимаем «Закрыть все 3» — ЗАД-114 переходит в «Готово»
    host.querySelector<HTMLButtonElement>('[data-test="help-demo-cascade-confirm"]')!.click();
    await flush();

    expect(host.querySelector('[data-test="help-demo-cascade-banner"]')).toBeNull();
    expect(host.querySelector('[data-test="help-demo-events"]')?.textContent).toContain('ЗАД-114 и 2 подзадачи закрыты');
    expect(taskRow()?.dataset.taskStatus).toBe('done');
    expect(taskRow()?.textContent).toContain('Готово');

    // Шаг 3: проверяем доску (Канбан) — ЗАД-114 находится в колонке «Готово»
    const boardTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
      b.textContent?.includes('Доска'),
    );
    boardTab!.click();
    await flush();
    expect(host.querySelector('[data-test="help-demo-board-col-done"] [data-task-id="t1"]')).not.toBeNull();
    expect(host.querySelector('[data-test="help-demo-board-col-in_progress"] [data-task-id="t1"]')).toBeNull();

    // Шаг 4: повторное нажатие «Закрыть с подзадачами» не показывает предупреждение о 2 открытых подзадачах
    host.querySelector<HTMLButtonElement>('[data-test="help-demo-cascade-trigger"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="help-demo-cascade-banner"]')).toBeNull();
    expect(host.querySelector('[data-test="help-demo-events"]')?.textContent).toContain('ЗАД-114 и подзадачи уже закрыты');
  });

  it('cascade close in EN tasks demo moves TSK-114 to Done with zero Cyrillic (#708)', async () => {
    setDefaultLocale('en');
    const host = await mountComp(HelpInteractiveDemo, { demoId: 'tasks' });

    host.querySelector<HTMLButtonElement>('[data-test="help-demo-cascade-trigger"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="help-demo-cascade-banner"]')?.textContent).toContain('TSK-114 still has 2 open subtasks');

    host.querySelector<HTMLButtonElement>('[data-test="help-demo-cascade-confirm"]')!.click();
    await flush();
    expect(host.querySelector<HTMLElement>('[data-task-id="t1"]')?.dataset.taskStatus).toBe('done');
    expect(host.querySelector('[data-test="help-demo-events"]')?.textContent).toContain('TSK-114 and 2 subtasks closed');

    host.querySelector<HTMLButtonElement>('[data-test="help-demo-cascade-trigger"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="help-demo-cascade-banner"]')).toBeNull();
    expect(host.querySelector('[data-test="help-demo-events"]')?.textContent).toContain('TSK-114 and subtasks are already closed');
    expect(/[А-Яа-яЁё]/.test(host.textContent ?? '')).toBe(false);
  });

  it('HelpCenterView задаёт aria-label на оба <nav>, min-w-0 на раскладке, сворачивает боковую панель на мобильных и держит кнопку «Все версии» >= 24px', async () => {
    const host = await mountComp(HelpCenterView, {
      initialTopic: 'mail',
      isSectionOpen: () => true,
      canOpenScreen: () => true,
    });

    const root = host.querySelector<HTMLElement>('[data-test="help-center-view"]');
    expect(root?.className).toContain('min-w-0');

    const reader = host.querySelector<HTMLElement>('section[aria-label="Статья справки"]');
    expect(reader?.className).toContain('min-w-0');

    const navs = [...host.querySelectorAll<HTMLElement>('nav')];
    expect(navs.length).toBeGreaterThanOrEqual(2);
    expect(navs.map((n) => n.getAttribute('aria-label'))).toEqual(
      expect.arrayContaining(['Разделы справки', 'На этой странице']),
    );

    // Мобильный переключатель сворачивает и раскрывает дерево разделов, а выбор статьи закрывает панель
    const toggle = host.querySelector<HTMLButtonElement>('[data-test="help-center-mobile-nav-toggle"]');
    const panel = host.querySelector<HTMLElement>('#help-center-sidebar-panel');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(panel?.className).toContain('hidden');

    toggle!.click();
    await flush();
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(panel?.className).not.toContain('hidden');

    const tasksNav = host.querySelector<HTMLButtonElement>('[data-test="help-nav-tasks"]');
    tasksNav!.click();
    await flush();
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');

    // Кнопка «Все версии» в карточке обновлений сохраняет минимальную высоту >= 24px (без h-auto p-0)
    const mailNav = host.querySelector<HTMLButtonElement>('[data-test="help-nav-mail"]');
    mailNav!.click();
    await flush();
    const allVersionsBtn = host.querySelector<HTMLButtonElement>('[data-test="help-all-versions"]');
    expect(allVersionsBtn).not.toBeNull();
    expect(allVersionsBtn?.className).toContain('min-h-6');
    expect(allVersionsBtn?.className).not.toContain('h-auto');
  });
});

describe('help/en/*.md English catalog and locale-aware Help Center', () => {
  const CYRILLIC_RE = /[А-Яа-яЁё]/;
  const LEGACY_PRODUCT_RE = /\bPlanfix\b/i;

  beforeEach(() => {
    resetHelpChangelogCache();
    mockUser.value = { id: 1, role: 'owner', isStaff: true };
    mockToken.value = 'tok-user-1';
    sheetContentProps.last = null;
    mockHistory.mockReset();
    mockHistory.mockResolvedValue({
      current: { version: '0.0.5', releasedAt: '2026-12-01T00:00:00Z' },
      pending: [mkEntry('mail-hold', 'Почта', 'new', 'Delayed send waits 30 seconds.', null)],
      releases: [],
    } satisfies ChangelogHistory);
  });

  it('loads all 14 help/en/*.md articles matching help/*.md slugs with zero Cyrillic or denied internal terms', () => {
    expect(ALL_HELP_ARTICLES_EN).toHaveLength(14);
    const ruSlugs = ALL_HELP_ARTICLES.map((a) => a.slug).sort();
    const enSlugs = ALL_HELP_ARTICLES_EN.map((a) => a.slug).sort();
    expect(enSlugs).toEqual(ruSlugs);

    const ruBySlug = new Map(ALL_HELP_ARTICLES.map((a) => [a.slug, a]));
    const enSlugsSet = new Set(enSlugs);

    const checkTextClean = (slug: string, label: string, text: string) => {
      expect(CYRILLIC_RE.test(text), `${slug} (${label}): unexpected Cyrillic in "${text}"`).toBe(false);
      expect(LEGACY_PRODUCT_RE.test(text), `${slug} (${label}): legacy product ref in "${text}"`).toBe(false);
    };

    const checkInlines = (slug: string, inlines: readonly HelpInline[]) => {
      for (const tok of inlines) {
        if (tok.type !== 'code') {
          expect(tok.value, `${slug}: raw backtick in "${tok.value}"`).not.toContain('`');
        }
        checkTextClean(slug, 'inline', tok.value);
      }
    };

    for (const art of ALL_HELP_ARTICLES_EN) {
      const ruArt = ruBySlug.get(art.slug)!;
      expect(art.order).toBe(ruArt.order);
      expect(art.icon).toBe(ruArt.icon);
      expect(art.section).toBe(ruArt.section);
      expect(art.screens).toEqual(ruArt.screens);
      expect(art.related).toEqual(ruArt.related);
      expect(HELP_CATEGORY_ORDER_EN).toContain(art.category);

      const enDemos = art.blocks.filter((b) => b.type === 'demo').map((b) => b.demoId);
      const ruDemos = ruArt.blocks.filter((b) => b.type === 'demo').map((b) => b.demoId);
      expect(enDemos).toEqual(ruDemos);

      if (art.changelog) {
        const canonical = toCanonicalChangelogSection(art.changelog);
        expect(SECTION_ORDER, `${art.slug}: unknown changelog "${art.changelog}"`).toContain(canonical);
        expect(canonical).toBe(ruArt.changelog);
      }

      checkTextClean(art.slug, 'title', art.title);
      checkTextClean(art.slug, 'summary', art.summary);
      checkTextClean(art.slug, 'category', art.category);
      if (art.changelog) checkTextClean(art.slug, 'changelog', art.changelog);
      checkTextClean(art.slug, 'searchText', art.searchText);
      for (const kw of art.keywords) checkTextClean(art.slug, 'keyword', kw);
      for (const rel of art.related) expect(enSlugsSet.has(rel)).toBe(true);

      for (const hItem of art.headings) {
        expect(hItem.text, `${art.slug}: raw backtick in heading "${hItem.text}"`).not.toContain('`');
        checkTextClean(art.slug, 'heading', hItem.text);
      }
      for (const block of art.blocks) {
        if (block.type === 'paragraph') checkInlines(art.slug, block.inlines);
        if (block.type === 'callout') {
          checkTextClean(art.slug, 'callout.title', block.title);
          checkInlines(art.slug, block.inlines);
        }
        if (block.type === 'list') block.items.forEach((item) => checkInlines(art.slug, item));
        if (block.type === 'table') {
          block.headers.forEach((cell) => checkInlines(art.slug, cell));
          block.rows.forEach((r) => r.forEach((cell) => checkInlines(art.slug, cell)));
        }
      }
    }
  });

  it('switches catalogs via getHelpArticles() and sorts English categories in canonical order', () => {
    expect(getHelpArticles('ru')).toBe(ALL_HELP_ARTICLES);
    expect(getHelpArticles('en')).toBe(ALL_HELP_ARTICLES_EN);

    setDefaultLocale('en');
    expect(getHelpArticles()).toBe(ALL_HELP_ARTICLES_EN);
    setDefaultLocale('ru');
    expect(getHelpArticles()).toBe(ALL_HELP_ARTICLES);

    const groups = groupHelpByCategory(ALL_HELP_ARTICLES_EN, 'en');
    expect(groups.map((g) => g.category)).toEqual([...HELP_CATEGORY_ORDER_EN]);

    const hitsSla = searchHelpArticles(ALL_HELP_ARTICLES_EN, 'sla');
    expect(hitsSla[0]?.article.slug).toBe('tickets');

    const hitsShortcuts = searchHelpArticles(ALL_HELP_ARTICLES_EN, 'keyboard shortcuts');
    expect(hitsShortcuts[0]?.article.slug).toBe('shortcuts');
  });

  it('matches Russian backend changelog sections when queried with English article changelog labels', () => {
    const history: ChangelogHistory = {
      current: { version: '0.0.5', releasedAt: '2026-12-01T00:00:00Z' },
      pending: [mkEntry('p1', 'Почта', 'new', 'New shelf feature', null)],
      releases: [
        {
          version: '0.0.5',
          releasedAt: '2026-12-01T00:00:00Z',
          entries: [mkEntry('r1', 'Почта', 'fix', 'Fixed spam filter', '0.0.5')],
        },
      ],
    };
    const updates = recentUpdatesForSection(history, 'Mail', 4, 'en');
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({ versionLabel: 'Update', entry: { slug: 'p1' } });
    expect(updates[1]).toMatchObject({ versionLabel: 'v0.0.5', entry: { slug: 'r1' } });
  });

  it('renders HelpDrawer and HelpCenterView reactively in English with interactive English playgrounds and zero Cyrillic', async () => {
    const activeLocale = ref<Locale>('en');
    setLocaleProvider(() => activeLocale.value);

    const drawerHost = await mountComp(HelpDrawer, {
      open: true,
      screenKey: 'mail',
      isSectionOpen: () => true,
      canOpenKnowledge: true,
      canOpenAi: true,
    });

    expect(drawerHost.textContent).toContain('AVATEAM Help');
    expect(drawerHost.textContent).toContain('Mail, Shelves & Rules');
    expect(drawerHost.textContent).toContain('Delayed send waits 30 seconds.');
    expect(CYRILLIC_RE.test(drawerHost.textContent ?? '')).toBe(false);

    // Live reactive switch from EN -> RU
    activeLocale.value = 'ru';
    await flush();
    expect(drawerHost.textContent).toContain('Почта, полки и правила');

    mountedApp?.unmount();
    mountedApp = null;
    document.body.innerHTML = '';

    // English HelpCenterView + interactive Mail & Tasks playgrounds
    activeLocale.value = 'en';
    const centerHost = await mountComp(HelpCenterView, {
      initialTopic: 'mail',
      isSectionOpen: () => true,
      canOpenScreen: () => true,
      canOpenKnowledge: true,
      canOpenAi: true,
    });

    expect(centerHost.textContent).toContain('AVATEAM Help Center');
    expect(CYRILLIC_RE.test(centerHost.textContent ?? '')).toBe(false);

    const sendBtn = [...centerHost.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Send Email'),
    );
    expect(sendBtn).toBeDefined();
    sendBtn!.click();
    await flush();
    expect(centerHost.querySelector('[data-test="help-demo-events"]')?.textContent).toContain(
      'Message queued for delayed send',
    );
    expect(CYRILLIC_RE.test(centerHost.textContent ?? '')).toBe(false);

    const tasksNav = centerHost.querySelector<HTMLButtonElement>('[data-test="help-nav-tasks"]');
    expect(tasksNav).not.toBeNull();
    tasksNav!.click();
    await flush();

    const boardTab = [...centerHost.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
      b.textContent?.includes('Board'),
    );
    expect(boardTab).toBeDefined();
    boardTab!.click();
    await flush();
    expect(centerHost.textContent).toContain('Switched to "Board (Kanban)" view');
    expect(centerHost.textContent).toContain('In Progress');
    expect(CYRILLIC_RE.test(centerHost.textContent ?? '')).toBe(false);
  });

  it('renders all 14 interactive playgrounds in English with zero Cyrillic text', async () => {
    setDefaultLocale('en');
    for (const demoId of HELP_DEMO_IDS) {
      const host = await mountComp(HelpInteractiveDemo, { demoId: demoId as HelpDemoId });
      const text = host.textContent ?? '';
      expect(text.length, `${demoId}: empty playground`).toBeGreaterThan(20);
      expect(CYRILLIC_RE.test(text), `${demoId}: Cyrillic leaked in EN playground: "${text}"`).toBe(false);
      mountedApp?.unmount();
      mountedApp = null;
      document.body.innerHTML = '';
    }
  });
});
