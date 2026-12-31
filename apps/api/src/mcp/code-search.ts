// Поиск и прогрессивное раскрытие MCP-инструментов для MCP Code Mode (`search_tools`).
//
// КРИТИЧЕСКОЕ ПРАВИЛО БЕЗОПАСНОСТИ:
// Фильтрация по политике API-ключа (`keyAllowsTool`) и коммерческой редакции
// (`edition.isMcpToolAllowed`) выполняется ДО любого подсчёта, группировки и поиска.
// Ограниченный ключ никогда не увидит ни названия, ни счётчика запрещённых или EE-инструментов.
import { t, type Locale } from '@avateam/shared';
import { requestLocale } from '../client-locale.js';
import { getEditionPlugin } from '../edition/loader.js';
import type { EditionPlugin } from '../edition/contract.js';
import { tools, type JsonSchema, type McpTool } from './tools.js';
import {
  KEY_TOOL_GROUPS,
  keyAllowsTool,
  keyToolGroup,
  READ_ONLY_KEY_TOOL_SET,
  type KeyToolGroup,
} from './key-policy.js';
import { toolCategories } from './data-categories.js';
import { withIdempotencySchema } from './idempotency.js';

export const DEFAULT_SEARCH_LIMIT = 10;
export const MAX_SEARCH_LIMIT = 25;

export interface SearchMcpToolsOptions {
  query?: string;
  group?: string;
  readOnlyOnly?: boolean;
  includeSchema?: boolean;
  limit?: number;
}

export interface SearchMcpToolEntry {
  name: string;
  description: string;
  readOnly: boolean;
  group: KeyToolGroup;
  groupName: string;
  categories: string[];
  inputSchema?: JsonSchema;
}

export interface SearchMcpToolsGroupSummary {
  key: KeyToolGroup;
  name: string;
  count: number;
}

export interface SearchMcpToolsResult {
  totalAvailable: number;
  totalMatched: number;
  groups: SearchMcpToolsGroupSummary[];
  tools: SearchMcpToolEntry[];
}

const GROUP_NAME_BY_KEY = new Map<KeyToolGroup, string>(KEY_TOOL_GROUPS.map((g) => [g.key, g.name]));
const GROUP_ORDER = new Map<KeyToolGroup, number>(KEY_TOOL_GROUPS.map((g, i) => [g.key, i]));

/** Привести строку к нижнему регистру и нормализовать «ё» → «е» для устойчивого русского поиска. */
export function normalizeSearchText(raw: string): string {
  return raw.toLowerCase().replace(/ё/g, 'е');
}

/** Разбить запрос на русские, латинские и цифровые токены. */
export function tokenizeSearchQuery(raw: string): string[] {
  const normalized = normalizeSearchText(raw);
  const tokens = normalized.split(/[^a-zа-я0-9]+/u).filter(Boolean);
  return [...new Set(tokens)];
}

/** Разбить имя параметра (camelCase / snake_case) на части для поиска по параметрам. */
function splitIdentifierWords(identifier: string): string[] {
  const spaced = identifier.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
  const parts = normalizeSearchText(spaced).split(/[^a-zа-я0-9]+/u).filter(Boolean);
  const full = normalizeSearchText(identifier);
  return [...new Set([full, ...parts])];
}

function clampSearchLimit(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_SEARCH_LIMIT;
  return Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.trunc(raw)));
}

function localizeSchema<T>(value: T, locale: Locale): T {
  if (locale === 'ru' || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => localizeSchema(item, locale)) as unknown as T;
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(source)) {
    out[key] = key === 'description' && typeof val === 'string'
      ? t(val, undefined, locale)
      : localizeSchema(val, locale);
  }
  return out as T;
}

interface IndexedTool {
  tool: McpTool;
  catalogIndex: number;
  readOnly: boolean;
  group: KeyToolGroup;
  groupName: string;
  description: string;
  categories: string[];
  effectiveSchema: JsonSchema;
  nameLower: string;
  nameParts: string[];
  groupNameLower: string;
  groupNameWords: string[];
  descLower: string;
  descWords: string[];
  categoriesLower: string[];
  paramNamesLower: string[];
  paramWords: string[];
}

function indexTool(tool: McpTool, catalogIndex: number, locale: Locale): IndexedTool {
  const readOnly = READ_ONLY_KEY_TOOL_SET.has(tool.name);
  const group = keyToolGroup(tool.name);
  const rawGroupName = GROUP_NAME_BY_KEY.get(group) ?? group;
  const groupName = locale === 'ru' ? rawGroupName : t(rawGroupName, undefined, locale);
  const description = locale === 'ru' ? tool.description : t(tool.description, undefined, locale);
  const categories = toolCategories(tool.name);
  const effectiveSchema = localizeSchema(withIdempotencySchema(tool.inputSchema, readOnly), locale);
  const nameLower = normalizeSearchText(tool.name);
  const nameParts = nameLower.split('_').filter(Boolean);
  // Индексируем и RU, и локализованные названия/описания, чтобы поиск работал на обоих языках.
  const combinedGroupName = groupName === rawGroupName ? rawGroupName : `${rawGroupName} ${groupName}`;
  const groupNameLower = normalizeSearchText(combinedGroupName);
  const groupNameWords = tokenizeSearchQuery(combinedGroupName);
  const combinedDesc = description === tool.description ? tool.description : `${tool.description} ${description}`;
  const descLower = normalizeSearchText(combinedDesc);
  const descWords = tokenizeSearchQuery(combinedDesc);
  const categoriesLower = categories.map(normalizeSearchText);

  const rawProps = effectiveSchema.properties;
  const propKeys = rawProps && typeof rawProps === 'object' && !Array.isArray(rawProps)
    ? Object.keys(rawProps)
    : [];
  const paramNamesLower = propKeys.map(normalizeSearchText);
  const paramWords = [...new Set(propKeys.flatMap(splitIdentifierWords))];

  return {
    tool,
    catalogIndex,
    readOnly,
    group,
    groupName,
    description,
    categories,
    effectiveSchema,
    nameLower,
    nameParts,
    groupNameLower,
    groupNameWords,
    descLower,
    descWords,
    categoriesLower,
    paramNamesLower,
    paramWords,
  };
}

function scoreTool(item: IndexedTool, fullQuery: string, queryTokens: readonly string[]): {
  score: number;
  matchedTokens: number;
} {
  let score = 0;

  // Прямое совпадение по имени инструмента — максимальный приоритет.
  const snakeQuery = queryTokens.join('_');
  if (item.nameLower === fullQuery || (snakeQuery && item.nameLower === snakeQuery)) {
    score += 200;
  } else if (fullQuery.length >= 2 && item.nameLower.startsWith(fullQuery)) {
    score += 80;
  } else if (fullQuery.length >= 2 && item.nameLower.includes(fullQuery)) {
    score += 50;
  }

  let matchedTokens = 0;
  for (const tok of queryTokens) {
    let tokScore = 0;

    // 1. Имя инструмента (высший вес).
    if (item.nameLower === tok || item.nameParts.includes(tok)) {
      tokScore += 45;
    } else if (item.nameLower.startsWith(tok) || item.nameParts.some((p) => p.startsWith(tok))) {
      tokScore += 28;
    } else if (item.nameLower.includes(tok)) {
      tokScore += 16;
    }

    // 2. Группа и русское название группы.
    if (item.group === tok) {
      tokScore += 22;
    } else if (item.group.includes(tok) || item.groupNameWords.some((w) => w.startsWith(tok))) {
      tokScore += 15;
    } else if (item.groupNameLower.includes(tok)) {
      tokScore += 10;
    }

    // 3. Категории источников данных (toolCategories).
    if (item.categoriesLower.includes(tok)) {
      tokScore += 18;
    } else if (item.categoriesLower.some((c) => c.startsWith(tok) || c.includes(tok))) {
      tokScore += 10;
    }

    // 4. Имена параметров в inputSchema.properties.
    if (item.paramNamesLower.includes(tok)) {
      tokScore += 15;
    } else if (item.paramWords.some((w) => w === tok || w.startsWith(tok))) {
      tokScore += 10;
    } else if (item.paramNamesLower.some((p) => p.includes(tok))) {
      tokScore += 6;
    }

    // 5. Описание инструмента.
    if (item.descWords.some((w) => w === tok || w.startsWith(tok))) {
      tokScore += 12;
    } else if (item.descLower.includes(tok)) {
      tokScore += 7;
    }

    if (tokScore > 0) {
      matchedTokens += 1;
      score += tokScore;
    }
  }

  // Бонус за полное покрытие многословного запроса.
  if (queryTokens.length > 1 && matchedTokens === queryTokens.length) {
    score += 35;
  }

  return { score, matchedTokens };
}

function toEntry(item: IndexedTool, includeSchema: boolean): SearchMcpToolEntry {
  return {
    name: item.tool.name,
    description: item.description,
    readOnly: item.readOnly,
    group: item.group,
    groupName: item.groupName,
    categories: item.categories,
    ...(includeSchema ? { inputSchema: item.effectiveSchema } : {}),
  };
}

/**
 * Поиск доступных MCP-инструментов с ранжированием и жёсткой предварительной фильтрацией
 * по `allowedTools` и коммерческой редакции (`edition.isMcpToolAllowed`).
 */
export function searchMcpTools(
  opts: SearchMcpToolsOptions = {},
  allowedTools: readonly string[] | null = null,
  edition: Pick<EditionPlugin, 'isMcpToolAllowed'> = getEditionPlugin(),
): SearchMcpToolsResult {
  const locale = requestLocale();
  // 1. Жёсткая фильтрация безопасности ДО любого подсчёта, группировки и поиска.
  const accessible = tools.filter(
    (tool) => keyAllowsTool(allowedTools, tool.name) && edition.isMcpToolAllowed(tool.name),
  );

  // 2. Порядок каталога: по группам KEY_TOOL_GROUPS, внутри группы — порядок объявления.
  const indexed = accessible
    .map((tool, idx) => indexTool(tool, idx, locale))
    .sort((a, b) => {
      const gDiff = (GROUP_ORDER.get(a.group) ?? 0) - (GROUP_ORDER.get(b.group) ?? 0);
      return gDiff !== 0 ? gDiff : a.catalogIndex - b.catalogIndex;
    });

  // 3. Фильтр readOnlyOnly (если запрошен).
  const pool = opts.readOnlyOnly ? indexed.filter((item) => item.readOnly) : indexed;

  // 4. Сводка групп строится строго по разрешённому пулу (без пустых и скрытых групп).
  const countsByGroup = new Map<KeyToolGroup, number>();
  for (const item of pool) {
    countsByGroup.set(item.group, (countsByGroup.get(item.group) ?? 0) + 1);
  }
  const groups: SearchMcpToolsGroupSummary[] = KEY_TOOL_GROUPS
    .map((g) => ({
      key: g.key,
      name: locale === 'ru' ? g.name : t(g.name, undefined, locale),
      count: countsByGroup.get(g.key) ?? 0,
    }))
    .filter((g) => g.count > 0);

  const includeSchema = opts.includeSchema !== false;
  const limit = clampSearchLimit(opts.limit);
  const targetGroup = opts.group?.trim().toLowerCase() || undefined;
  const rawQuery = opts.query?.trim() ?? '';
  const queryTokens = rawQuery ? tokenizeSearchQuery(rawQuery) : [];
  const fullQuery = rawQuery ? normalizeSearchText(rawQuery) : '';

  // 5. Фильтр по группе (если задана).
  const candidates = targetGroup
    ? pool.filter((item) => item.group === targetGroup)
    : pool;

  // 6. Если запрос пустой — возвращаем компактную сводку и топ-N инструментов каталога.
  if (queryTokens.length === 0) {
    return {
      totalAvailable: pool.length,
      totalMatched: candidates.length,
      groups,
      tools: candidates.slice(0, limit).map((item) => toEntry(item, includeSchema)),
    };
  }

  // 7. Ранжирование совпадений по запросу.
  // Для snake_case-идентификаторов (например `mail_list_mailboxes`, `wiki_search`, `contract_list`)
  // требуем совпадение всех частей имени, чтобы общий префикс (`list`, `get`) не подмешивал
  // посторонние инструменты и не засорял выдачу.
  const isSnakeIdentifier = /^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(rawQuery);
  const scored = candidates
    .map((item, orderIdx) => {
      const { score, matchedTokens } = scoreTool(item, fullQuery, queryTokens);
      return { item, score, matchedTokens, orderIdx };
    })
    .filter((entry) => entry.score > 0 && (!isSnakeIdentifier || entry.matchedTokens === queryTokens.length))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.matchedTokens !== a.matchedTokens) return b.matchedTokens - a.matchedTokens;
      return a.orderIdx - b.orderIdx;
    });

  return {
    totalAvailable: pool.length,
    totalMatched: scored.length,
    groups,
    tools: scored.slice(0, limit).map((entry) => toEntry(entry.item, includeSchema)),
  };
}
