// Результат MCP-инструмента для модели. HTTP-ответ человеку остаётся полным,
// но беседа не должна тащить в контекст сотни колонок и тысячи карточек.

import { localizeDatesForModel } from '../local-dates.js';
import { CHAT_ANALYSIS_TOOL_NAME } from './chat-code-tool.js';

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

/** Карточки доски: точные счётчики и выборка с исполнителями, сроком, приоритетом и статусом (#621). */
function cardsForModel(result: Row): unknown {
  const cards = rows(result.cards);
  const perColumn = new Map<string, number>();
  for (const card of cards) {
    const columnId = String(card.columnId ?? 'unknown');
    perColumn.set(columnId, (perColumn.get(columnId) ?? 0) + 1);
  }
  const compact = cards.slice(0, 25).map((card) => {
    const assignees = rows(card.assignees).map((a) => ({ id: a.id, name: a.name }));
    return {
      id: card.id,
      title: String(card.title ?? '').slice(0, 120),
      columnId: card.columnId,
      statusKey: card.statusKey ?? null,
      ...(card.statusName != null ? { statusName: card.statusName } : {}),
      // #621: исполнители, срок и приоритет нужны для анализа загрузки.
      ...(Array.isArray(card.assignees) ? { assignees } : {}),
      ...(card.assigneeIds !== undefined ? { assigneeIds: card.assigneeIds } : {}),
      ...(card.dueAt != null ? { dueAt: card.dueAt } : {}),
      ...(card.dueAtLocal != null ? { dueAtLocal: card.dueAtLocal } : {}),
      ...(card.priority != null ? { priority: card.priority } : {}),
      ...(card.severity != null ? { severity: card.severity } : {}),
      ...(card.estimate != null ? { estimate: card.estimate } : {}),
      ...(typeof card.blockedByCount === 'number' && card.blockedByCount > 0
        ? { blockedByCount: card.blockedByCount }
        : {}),
    };
  });

  const columnCounts = [...perColumn].map(([columnId, count]) => ({ columnId, count }));
  const buildPayload = (shown: typeof compact) => ({
    boardId: result.boardId,
    count: cards.length,
    columnCounts,
    cards: shown,
    ...(cards.length > shown.length ? {
      truncated: true,
      hint: `Показаны первые ${shown.length} из ${cards.length} карточек. Для конкретной записи используйте search_records или get_record.`,
    } : {}),
  });

  // Если карточки особенно многословны, сокращаем число карточек целиком,
  // а не обрываем JSON посередине строки.
  let limit = compact.length;
  let payload = buildPayload(compact);
  while (limit > 1 && JSON.stringify(payload).length > MAX_CHAT_TOOL_RESULT_CHARS) {
    limit = Math.max(1, Math.floor(limit * 0.75));
    payload = buildPayload(compact.slice(0, limit));
  }
  return payload;
}

/** Очистить HTML текстового блока вики до читаемого текста. */
function stripWikiHtml(html: string): string {
  return html
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .trim();
}

/** Статья базы знаний для модели: чистый текст + встроенные доски (блоки type='board', #620). */
function wikiPageForModel(result: Row): unknown {
  const blocks = rows(result.blocks);
  const text = blocks
    .filter((b) => b.type === 'text' && typeof b.html === 'string')
    .map((b) => stripWikiHtml(String(b.html)))
    .filter(Boolean)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // #620: встроенные доски — часть содержимого страницы.
  const boards = blocks
    .filter((b) => b.type === 'board')
    .map((b) => {
      const columns = rows(b.columns);
      return {
        boardId: b.boardId,
        name: b.name ?? null,
        view: b.view ?? null,
        ...(b.closedAt != null ? { closedAt: b.closedAt } : {}),
        summary: b.summary ?? null,
        ...(columns.length > 0 ? {
          columns: columns.slice(0, 15).map((c) => {
            const cards = rows(c.cards);
            return {
              name: c.name,
              count: cards.length,
              cards: cards.slice(0, 10).map((card) => ({ id: card.id, title: String(card.title ?? '').slice(0, 120) })),
              ...(cards.length > 10 ? { truncated: true } : {}),
            };
          }),
          ...(columns.length > 15 ? { truncated: true } : {}),
        } : {}),
      };
    });
  const otherBlockTypes = [...new Set(
    blocks
      .filter((b) => b.type !== 'board' && !(b.type === 'text' && typeof b.html === 'string'))
      .map((b) => String(b.type ?? 'unknown')),
  )];

  const boardsChars = boards.length > 0 ? JSON.stringify(boards).length : 0;
  const maxChars = Math.max(1_500, Math.min(6_000, MAX_CHAT_TOOL_RESULT_CHARS - boardsChars - 600));
  const truncated = text.length > maxChars;
  return {
    id: result.id,
    title: result.title,
    space: result.space,
    kind: result.kind,
    updatedAt: result.updatedAt,
    createdByName: result.createdByName ?? null,
    ...(boards.length > 0 ? { boards } : {}),
    ...(otherBlockTypes.length > 0 ? { otherBlockTypes } : {}),
    content: truncated ? `${text.slice(0, maxChars).trimEnd()}…` : text,
    ...(truncated ? { truncated: true } : {}),
  };
}

/** Результат read-only анализа run_analysis: при нехватке места сначала сжимаем логи. */
function analysisForModel(result: Row): unknown {
  const logs = Array.isArray(result.logs) ? result.logs : [];
  const compact: Row = {
    result: result.result ?? null,
    logs,
    ...(result.stats !== undefined ? { stats: result.stats } : {}),
  };
  if (JSON.stringify(compact).length <= MAX_CHAT_TOOL_RESULT_CHARS || logs.length === 0) {
    return compact;
  }
  return {
    result: result.result ?? null,
    logs: logs.slice(0, 10),
    logsTruncated: true,
    ...(result.stats !== undefined ? { stats: result.stats } : {}),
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
        : name === CHAT_ANALYSIS_TOOL_NAME && result
          ? analysisForModel(result)
          : data ?? null;
  const text = JSON.stringify(value);
  if (text.length <= MAX_CHAT_TOOL_RESULT_CHARS) return text;

  return JSON.stringify({
    truncated: true,
    originalChars: text.length,
    count: result?.count ?? null,
    meta: result?.meta ?? null,
    ...(result?.stats !== undefined ? { stats: result.stats } : {}),
    preview: text.slice(0, 7_000),
    hint: name === CHAT_ANALYSIS_TOOL_NAME
      ? 'Результат анализа сокращён для контекста модели. Отфильтруйте или агрегируйте данные перед return в run_analysis.'
      : 'Результат сокращён для контекста модели. Уточните запрос к инструменту.',
  });
}
