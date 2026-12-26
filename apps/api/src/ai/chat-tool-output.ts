// Результат MCP-инструмента для модели. HTTP-ответ человеку остаётся полным,
// но беседа не должна тащить в контекст сотни колонок и тысячи карточек.

import { localizeDatesForModel } from '../local-dates.js';

export const MAX_CHAT_TOOL_RESULT_CHARS = 10_000;

type Row = Record<string, unknown>;

function row(value: unknown): Row | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : null;
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(row).filter((r): r is Row => r !== null) : [];
}

/** Список досок: точный счёт по проектам, без полного описания 314+ колонок. */
function boardsForModel(result: Row): unknown {
  const boards = rows(result.boards);
  const includeColumns = boards.length <= 5;
  const projects = new Map<string, {
    projectId: unknown; projectName: unknown; boardCount: number; boards: unknown[];
  }>();

  for (const board of boards) {
    const projectId = board.projectId ?? null;
    const key = String(projectId);
    let project = projects.get(key);
    if (!project) {
      project = { projectId, projectName: board.projectName ?? null, boardCount: 0, boards: [] };
      projects.set(key, project);
    }
    project.boardCount += 1;
    const columns = rows(board.columns);
    project.boards.push({
      id: board.id,
      name: board.name,
      cardCount: board.cardCount,
      columnCount: columns.length,
      ...(includeColumns ? { columns: columns.map((c) => ({
        id: c.id, name: c.name, stage: c.stage, statusKey: c.statusKey,
      })) } : {}),
    });
  }

  return {
    count: boards.length,
    projects: [...projects.values()],
    ...(!includeColumns ? { hint: 'Для названий колонок запросите list_boards с projectId.' } : {}),
  };
}

/** Карточки доски: точные счётчики и ограниченная выборка для обзора. */
function cardsForModel(result: Row): unknown {
  const cards = rows(result.cards);
  const perColumn = new Map<string, number>();
  for (const card of cards) {
    const columnId = String(card.columnId ?? 'unknown');
    perColumn.set(columnId, (perColumn.get(columnId) ?? 0) + 1);
  }
  const shown = cards.slice(0, 25).map((card) => ({
    id: card.id,
    title: String(card.title ?? '').slice(0, 120),
    columnId: card.columnId,
    statusKey: card.statusKey,
  }));
  return {
    boardId: result.boardId,
    count: cards.length,
    columnCounts: [...perColumn].map(([columnId, count]) => ({ columnId, count })),
    cards: shown,
    ...(cards.length > shown.length ? {
      truncated: true,
      hint: 'Показаны первые 25 карточек. Для конкретной записи используйте search_records или get_record.',
    } : {}),
  };
}

/** Статья базы знаний для модели: чистый текст вместо HTML-тегов и блоков. */
function wikiPageForModel(result: Row): unknown {
  const blocks = rows(result.blocks);
  const text = blocks
    .filter((b) => b.type === 'text' && typeof b.html === 'string')
    .map((b) => String(b.html)
      .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .trim())
    .filter(Boolean)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const maxChars = 6_000;
  const truncated = text.length > maxChars;
  return {
    id: result.id,
    title: result.title,
    space: result.space,
    kind: result.kind,
    updatedAt: result.updatedAt,
    createdByName: result.createdByName ?? null,
    content: truncated ? `${text.slice(0, maxChars).trimEnd()}…` : text,
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * Никогда не посылаем модели необрезанный результат большой выборки.
 *
 * С поясом пользователя переводим даты и сроки прямо в местное время
 * (localizeDatesForModel, local-dates.ts), не оставляя рядом UTC-ISO: по нему
 * модель продолжала называть дату на день раньше (GitLab #48).
 */
export function chatToolOutput(name: string, out: unknown, timeZone?: string): string {
  const data = timeZone ? localizeDatesForModel(out, timeZone) : out;
  const result = row(data);
  const value = name === 'list_boards' && result && Array.isArray(result.boards)
    ? boardsForModel(result)
    : name === 'board_cards' && result && Array.isArray(result.cards)
      ? cardsForModel(result)
      : name === 'wiki_get' && result && Array.isArray(result.blocks)
        ? wikiPageForModel(result)
        : data ?? null;
  const text = JSON.stringify(value);
  if (text.length <= MAX_CHAT_TOOL_RESULT_CHARS) return text;

  return JSON.stringify({
    truncated: true,
    originalChars: text.length,
    count: result?.count ?? null,
    meta: result?.meta ?? null,
    preview: text.slice(0, 7_000),
    hint: 'Результат сокращён для контекста модели. Уточните запрос к инструменту.',
  });
}
