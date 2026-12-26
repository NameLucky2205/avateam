// Разбор и поиск системных статей справки Team ERP (help/*.md и help/en/*.md).
//
// Без v-html и сторонних markdown-библиотек: каждое правило даёт строго типизированный
// AST-узел (заголовок, абзац, список, Banner-врезка, таблица, жирный текст, клавиша).
// Это исключает XSS по конструкции и не раздувает бандл.

import { isGlassIconName, type GlassIconName } from '@avateam/design-kit';
import { getLocale, intlLocale, type Locale } from '@avateam/shared';
import type { BannerTone } from '@/components/ui/banner';
import type { ChangelogHistory, WhatsNewEntry } from '../api';

export type HelpInline =
  | { readonly type: 'text'; readonly value: string }
  | { readonly type: 'strong'; readonly value: string }
  | { readonly type: 'code'; readonly value: string };

export type HelpDemoId =
  | 'getting-started'
  | 'shortcuts'
  | 'tasks'
  | 'calendar'
  | 'mail'
  | 'tickets'
  | 'crm'
  | 'documents'
  | 'finance'
  | 'dev'
  | 'knowledge'
  | 'reports'
  | 'assistant'
  | 'settings';

export const HELP_DEMO_IDS: ReadonlySet<string> = new Set<HelpDemoId>([
  'getting-started', 'shortcuts', 'tasks', 'calendar', 'mail', 'tickets',
  'crm', 'documents', 'finance', 'dev', 'knowledge', 'reports', 'assistant', 'settings',
]);

export type HelpBlock =
  | { readonly type: 'heading'; readonly id: string; readonly text: string }
  | { readonly type: 'paragraph'; readonly inlines: readonly HelpInline[] }
  | { readonly type: 'list'; readonly ordered: boolean; readonly items: readonly (readonly HelpInline[])[] }
  | { readonly type: 'callout'; readonly tone: BannerTone; readonly title: string; readonly inlines: readonly HelpInline[] }
  | { readonly type: 'table'; readonly headers: readonly (readonly HelpInline[])[]; readonly rows: readonly (readonly (readonly HelpInline[])[])[] }
  | { readonly type: 'demo'; readonly demoId: HelpDemoId };

export interface HelpHeading {
  readonly id: string;
  readonly text: string;
}

export interface HelpArticle {
  readonly slug: string;
  readonly title: string;
  readonly category: string;
  readonly order: number;
  readonly icon: GlassIconName;
  /** Ключ раздела для проверки прав sectionOpen(); null — видна всем авторизованным. */
  readonly section: string | null;
  /** Название раздела в CHANGE_SECTIONS для блока «Недавние обновления этого раздела». */
  readonly changelog: string | null;
  /** Ключи экранов (mail, type:task, documents…), при открытии которых F1 показывает эту статью. */
  readonly screens: readonly string[];
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly related: readonly string[];
  readonly blocks: readonly HelpBlock[];
  readonly headings: readonly HelpHeading[];
  /** Нормализованный текст статьи для быстрого полнотекстового поиска. */
  readonly searchText: string;
}

export interface HelpCategoryGroup {
  readonly category: string;
  readonly articles: readonly HelpArticle[];
}

export interface HelpSearchHit {
  readonly article: HelpArticle;
  readonly score: number;
  readonly matchedHeading: string | null;
}

export interface HelpChangelogItem {
  readonly entry: WhatsNewEntry;
  readonly versionLabel: string;
}

export const HELP_CATEGORY_ORDER: readonly string[] = [
  'Основы',
  'Работа',
  'Коммуникации',
  'Продажи и финансы',
  'Разработка и знания',
  'Аналитика и ИИ',
  'Настройки',
];

export const HELP_CATEGORY_ORDER_EN: readonly string[] = [
  'Basics',
  'Work',
  'Communications',
  'Sales & Finance',
  'Development & Knowledge',
  'Analytics & AI',
  'Settings',
];

export function getHelpCategoryOrder(locale: Locale = getLocale()): readonly string[] {
  return locale === 'en' ? HELP_CATEGORY_ORDER_EN : HELP_CATEGORY_ORDER;
}

export function localizeHelpCategory(category: string, locale: Locale = getLocale()): string {
  const ruIdx = HELP_CATEGORY_ORDER.indexOf(category);
  if (ruIdx !== -1) return (locale === 'en' ? HELP_CATEGORY_ORDER_EN : HELP_CATEGORY_ORDER)[ruIdx]!;
  const enIdx = HELP_CATEGORY_ORDER_EN.indexOf(category);
  if (enIdx !== -1) return (locale === 'en' ? HELP_CATEGORY_ORDER_EN : HELP_CATEGORY_ORDER)[enIdx]!;
  return category;
}

/** Bidirectional mapping between canonical RU CHANGE_SECTIONS and English display labels. */
export const HELP_CHANGELOG_SECTION_PAIRS: readonly (readonly [string, string])[] = [
  ['Почта', 'Mail'],
  ['Задачи и проекты', 'Tasks & Projects'],
  ['Обращения', 'Tickets'],
  ['Звонки', 'Calls'],
  ['Сделки и клиенты', 'Deals & Companies'],
  ['Договоры и документы', 'Contracts & Documents'],
  ['Финансы', 'Finance'],
  ['Календарь', 'Calendar'],
  ['Отчёты', 'Reports'],
  ['Сотрудники и профиль', 'Team & Profile'],
  ['Разработка', 'Development'],
  ['Ассистент', 'AI Assistant'],
  ['Настройки и права', 'Settings & Permissions'],
  ['Общее', 'General'],
];

const CHANGELOG_TO_RU = new Map<string, string>(
  HELP_CHANGELOG_SECTION_PAIRS.flatMap(([ru, en]) => [
    [ru, ru],
    [en, ru],
  ]),
);

const CHANGELOG_TO_EN = new Map<string, string>(
  HELP_CHANGELOG_SECTION_PAIRS.flatMap(([ru, en]) => [
    [ru, en],
    [en, en],
  ]),
);

/** Normalize a RU or EN changelog section name to the canonical backend CHANGE_SECTIONS key. */
export function toCanonicalChangelogSection(section: string | null | undefined): string | null {
  if (!section) return null;
  const trimmed = section.trim();
  if (!trimmed) return null;
  return CHANGELOG_TO_RU.get(trimmed) ?? trimmed;
}

/** Localize a changelog section label for UI display. */
export function localizeChangelogSection(section: string, locale: Locale = getLocale()): string {
  const trimmed = section.trim();
  if (locale === 'en') return CHANGELOG_TO_EN.get(trimmed) ?? trimmed;
  return CHANGELOG_TO_RU.get(trimmed) ?? trimmed;
}

const CALLOUT_META_BY_LOCALE: Readonly<
  Record<Locale, Readonly<Record<string, { readonly tone: BannerTone; readonly title: string }>>>
> = {
  ru: {
    NOTE: { tone: 'info', title: 'На заметку' },
    TIP: { tone: 'success', title: 'Совет' },
    IMPORTANT: { tone: 'warning', title: 'Важно' },
    WARNING: { tone: 'danger', title: 'Внимание' },
  },
  en: {
    NOTE: { tone: 'info', title: 'Note' },
    TIP: { tone: 'success', title: 'Tip' },
    IMPORTANT: { tone: 'warning', title: 'Important' },
    WARNING: { tone: 'danger', title: 'Warning' },
  },
};

export function getCalloutMeta(locale: Locale = getLocale()) {
  return CALLOUT_META_BY_LOCALE[locale];
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,64}$/;

function splitCsv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function slugifyHeading(text: string, used: Set<string>): string {
  const base = text
    .toLowerCase()
    .replace(/[`*_~()[\]«»".,:;!?/\\]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-') || 'section';
  let id = base;
  let n = 2;
  while (used.has(id)) {
    id = `${base}-${n++}`;
  }
  used.add(id);
  return id;
}

/** Разобрать встроенное выделение **жирный** и `клавиша/код` в массив узлов. */
export function parseInlines(input: string): HelpInline[] {
  const out: HelpInline[] = [];
  const tokenRe = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(input)) !== null) {
    if (m.index > lastIndex) {
      out.push({ type: 'text', value: input.slice(lastIndex, m.index) });
    }
    if (m[1] !== undefined) {
      out.push({ type: 'strong', value: m[1] });
    } else if (m[2] !== undefined) {
      out.push({ type: 'code', value: m[2] });
    }
    lastIndex = m.index + m[0].length;
  }
  if (lastIndex < input.length) {
    out.push({ type: 'text', value: input.slice(lastIndex) });
  }
  return out.length > 0 ? out : [{ type: 'text', value: input }];
}

function inlinesToPlain(inlines: readonly HelpInline[]): string {
  return inlines.map((i) => i.value).join('');
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseBody(
  body: string,
  locale: Locale = 'ru',
): { blocks: HelpBlock[]; headings: HelpHeading[]; plainParts: string[] } {
  const calloutMeta = CALLOUT_META_BY_LOCALE[locale];
  const lines = body.replace(/\r/g, '').split('\n');
  const blocks: HelpBlock[] = [];
  const headings: HelpHeading[] = [];
  const plainParts: string[] = [];
  const usedIds = new Set<string>();

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // :::demo <id> — интерактивный мини-экран с демо-данными и журналом событий
    const demoMatch = /^:::demo\s+([a-z0-9-]+)\s*$/.exec(trimmed);
    if (demoMatch) {
      const id = demoMatch[1]!;
      if (!HELP_DEMO_IDS.has(id)) {
        throw new Error(`неизвестный интерактивный экран :::demo ${id}`);
      }
      blocks.push({ type: 'demo', demoId: id as HelpDemoId });
      i++;
      continue;
    }

    // ## Заголовок раздела
    const hMatch = /^##\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      const text = hMatch[1]!.trim();
      const id = slugifyHeading(text, usedIds);
      blocks.push({ type: 'heading', id, text });
      headings.push({ id, text });
      plainParts.push(text);
      i++;
      continue;
    }

    // > [!NOTE|TIP|IMPORTANT|WARNING]
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i++;
      }
      const first = quoteLines[0] ?? '';
      const marker = /^\[!(NOTE|TIP|IMPORTANT|WARNING)\]\s*(.*)$/.exec(first);
      const meta = marker ? calloutMeta[marker[1]!]! : calloutMeta.NOTE!;
      const textLines = marker
        ? [marker[2]!, ...quoteLines.slice(1)].filter((s) => s.trim().length > 0)
        : quoteLines.filter((s) => s.trim().length > 0);
      const text = textLines.join(' ').trim();
      if (text) {
        const inlines = parseInlines(text);
        blocks.push({ type: 'callout', tone: meta.tone, title: meta.title, inlines });
        plainParts.push(inlinesToPlain(inlines));
      }
      continue;
    }

    // Таблица Markdown
    if (trimmed.startsWith('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headers = splitTableRow(trimmed).map((cell) => parseInlines(cell));
      plainParts.push(...headers.map(inlinesToPlain));
      i += 2;
      const rows: (readonly HelpInline[])[][] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('|')) {
        const cells = splitTableRow(lines[i]!).map((cell) => parseInlines(cell));
        plainParts.push(...cells.map(inlinesToPlain));
        rows.push(cells);
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Нумерованный список (1. ...)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: HelpInline[][] = [];
      while (i < lines.length) {
        const cur = lines[i]!.trim();
        const itemMatch = /^\d+\.\s+(.*)$/.exec(cur);
        if (itemMatch) {
          let buf = itemMatch[1]!.trim();
          i++;
          // Подпункты-продолжения с отступом
          while (i < lines.length && /^\s{2,}-\s+/.test(lines[i]!)) {
            buf += ` • ${lines[i]!.trim().replace(/^-\s+/, '')}`;
            i++;
          }
          const inlines = parseInlines(buf);
          items.push(inlines);
          plainParts.push(inlinesToPlain(inlines));
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Маркированный список (- ...)
    if (/^-\s+/.test(trimmed)) {
      const items: HelpInline[][] = [];
      while (i < lines.length && /^-\s+/.test(lines[i]!.trim())) {
        const text = lines[i]!.trim().replace(/^-\s+/, '').trim();
        const inlines = parseInlines(text);
        items.push(inlines);
        plainParts.push(inlinesToPlain(inlines));
        i++;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Обычный абзац
    const paraLines: string[] = [trimmed];
    i++;
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      !/^(##\s|>|\||-\s|\d+\.\s|:::demo\s)/.test(lines[i]!.trim())
    ) {
      paraLines.push(lines[i]!.trim());
      i++;
    }
    const inlines = parseInlines(paraLines.join(' '));
    blocks.push({ type: 'paragraph', inlines });
    plainParts.push(inlinesToPlain(inlines));
  }

  return { blocks, headings, plainParts };
}

/** Разобрать файл справки help/<slug>.md. Бросает понятную ошибку при нарушении формата. */
export function parseHelpArticle(filename: string, raw: string, locale: Locale = 'ru'): HelpArticle {
  const m = /^\s*---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!m) throw new Error(`${filename}: отсутствует шапка frontmatter между строками «---»`);

  const fields = new Map<string, string>();
  for (const line of m[1]!.replace(/\r/g, '').split('\n')) {
    if (!line.trim()) continue;
    const kv = /^([^:]+):(.*)$/.exec(line);
    if (!kv) throw new Error(`${filename}: некорректная строка шапки «${line.trim()}»`);
    fields.set(kv[1]!.trim().toLowerCase(), kv[2]!.trim());
  }

  const slug = fields.get('slug') ?? '';
  if (!SLUG_RE.test(slug)) throw new Error(`${filename}: некорректный slug «${slug}»`);

  const title = fields.get('title') ?? '';
  if (!title) throw new Error(`${filename}: не указан title`);

  const category = fields.get('category') ?? '';
  if (!category) throw new Error(`${filename}: не указана category`);

  const order = Number(fields.get('order'));
  if (!Number.isInteger(order)) throw new Error(`${filename}: order должен быть целым числом`);

  const iconRaw = fields.get('icon') ?? 'circle-question-mark';
  if (!isGlassIconName(iconRaw)) {
    throw new Error(`${filename}: неизвестная иконка GlassIcon «${iconRaw}»`);
  }

  const summary = fields.get('summary') ?? '';
  if (!summary) throw new Error(`${filename}: не указан summary`);

  const section = fields.get('section') || null;
  const changelog = fields.get('changelog') || null;
  const screens = splitCsv(fields.get('screens'));
  const keywords = splitCsv(fields.get('keywords'));
  const related = splitCsv(fields.get('related'));

  const { blocks, headings, plainParts } = parseBody(m[2]!, locale);
  if (blocks.length === 0) throw new Error(`${filename}: пустое содержимое статьи`);

  const searchText = [title, summary, keywords.join(' '), plainParts.join(' ')]
    .join(' ')
    .toLowerCase();

  return {
    slug,
    title,
    category,
    order,
    icon: iconRaw,
    section,
    changelog,
    screens,
    summary,
    keywords,
    related,
    blocks,
    headings,
    searchText,
  };
}

/** Отфильтровать статьи и связанные ссылки по правам доступа пользователя к разделам. */
export function filterAccessibleHelp(
  articles: readonly HelpArticle[],
  isSectionOpen: (sectionKey: string) => boolean,
): HelpArticle[] {
  const visible = articles.filter((a) => !a.section || isSectionOpen(a.section));
  const allowedSlugs = new Set(visible.map((a) => a.slug));
  return visible.map((a) => ({
    ...a,
    related: a.related.filter((slug) => allowedSlugs.has(slug)),
  }));
}

/** Сгруппировать статьи по категориям в фиксированном порядке (поддерживает RU и EN категории). */
export function groupHelpByCategory(
  articles: readonly HelpArticle[],
  locale: Locale = getLocale(),
): HelpCategoryGroup[] {
  const byCat = new Map<string, HelpArticle[]>();
  for (const a of articles) {
    const list = byCat.get(a.category) ?? [];
    list.push(a);
    byCat.set(a.category, list);
  }
  const rank = (cat: string): number => {
    const ruIdx = HELP_CATEGORY_ORDER.indexOf(cat);
    if (ruIdx !== -1) return ruIdx;
    const enIdx = HELP_CATEGORY_ORDER_EN.indexOf(cat);
    if (enIdx !== -1) return enIdx;
    return HELP_CATEGORY_ORDER.length;
  };
  const tag = intlLocale(locale);
  return [...byCat.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, tag))
    .map(([category, list]) => ({
      category,
      articles: [...list].sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, tag)),
    }));
}

/** Определить статью, подходящую к текущему открытому экрану Team ERP. */
export function resolveContextArticleSlug(
  screenKey: string | null | undefined,
  articles: readonly HelpArticle[],
): string {
  const key = (screenKey ?? '').trim().toLowerCase();
  if (key) {
    const exact = articles.find((a) => a.screens.some((s) => s.toLowerCase() === key));
    if (exact) return exact.slug;
  }
  const fallback = articles.find((a) => a.slug === 'getting-started');
  return fallback?.slug ?? articles[0]?.slug ?? 'getting-started';
}

/** Полнотекстовый поиск по статьям справки с ранжированием по релевантности. */
export function searchHelpArticles(
  articles: readonly HelpArticle[],
  rawQuery: string,
): HelpSearchHit[] {
  const terms = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];

  const hits: HelpSearchHit[] = [];
  for (const article of articles) {
    if (!terms.every((t) => article.searchText.includes(t))) continue;

    const titleLow = article.title.toLowerCase();
    const summaryLow = article.summary.toLowerCase();
    const kwLow = article.keywords.join(' ').toLowerCase();
    let score = 0;
    let matchedHeading: string | null = null;

    for (const term of terms) {
      if (titleLow.includes(term)) score += titleLow.startsWith(term) ? 14 : 10;
      if (kwLow.includes(term)) score += 7;
      if (summaryLow.includes(term)) score += 4;
      const h = article.headings.find((item) => item.text.toLowerCase().includes(term));
      if (h) {
        score += 5;
        if (!matchedHeading) matchedHeading = h.text;
      }
      score += 1;
    }
    hits.push({ article, score, matchedHeading });
  }

  return hits.sort((a, b) => b.score - a.score || a.article.order - b.article.order);
}

/** Последние записи «Что нового» для раздела текущей статьи справки. */
export function recentUpdatesForSection(
  history: ChangelogHistory | null,
  changelogSection: string | null,
  limit = 4,
  locale: Locale = getLocale(),
): HelpChangelogItem[] {
  const canonicalTarget = toCanonicalChangelogSection(changelogSection);
  if (!history || !canonicalTarget) return [];
  const items: HelpChangelogItem[] = [];
  const pendingLabel = locale === 'en' ? 'Update' : 'Обновление';

  const matchesSection = (entrySection: string): boolean =>
    toCanonicalChangelogSection(entrySection) === canonicalTarget;

  for (const entry of history.pending) {
    if (matchesSection(entry.section)) {
      items.push({ entry, versionLabel: pendingLabel });
    }
  }

  const sortedReleases = [...history.releases].sort((a, b) =>
    b.version.localeCompare(a.version, 'en', { numeric: true }),
  );
  for (const rel of sortedReleases) {
    for (const entry of rel.entries) {
      if (matchesSection(entry.section)) {
        items.push({ entry, versionLabel: `v${rel.version}` });
      }
    }
  }

  return items.slice(0, limit);
}
