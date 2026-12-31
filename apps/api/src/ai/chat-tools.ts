// Инструменты ассистента: какие даём модели, что он делает сам и что только
// предлагает человеку.
//
// Реестр не свой: берём готовые MCP-инструменты (../mcp/tools.js) — те самые,
// которыми работают агенты. Они уже тонкая обёртка над записями, поиском и
// метамоделью, уже проверяют права Viewer и уже разбирают недоверенный ввод.
// Второй набор тех же инструментов означал бы две правды о том, что ассистенту
// позволено.
//
// Читающее исполняется сразу: ошибся в запросе — нашёл не то, и только.
// Пишущее меняет общие данные, и ошибка модели становится чужой задачей или
// лишним комментарием в ленте клиента — поэтому оно возвращается человеку
// карточкой действия и ждёт нажатия (решение владельца 14.09.2026).

import type { ToolDef } from './provider.js';
import { requestLocale } from '../client-locale.js';
import { tools as mcpTools } from '../mcp/tools.js';
import type { McpTool } from '../mcp/args.js';
import type { Viewer } from '../records.js';
import { normalizeToolArguments } from './tool-arguments.js';
import {
  CHAT_ANALYSIS_READ_TOOLS,
  CHAT_ANALYSIS_TOOL_DEF,
  CHAT_ANALYSIS_TOOL_NAME,
} from './chat-code-tool.js';

/**
 * Что даём модели в чате. Служебное хозяйство агентов (свои минуты, токены,
 * коммиты, поручения) человеку тут не нужно, а каждая лишняя схема — это
 * токены в каждом запросе и лишний повод модели запутаться.
 */
const CHAT_TOOL_NAMES: readonly string[] = [
  'search_records', 'my_tasks', 'get_record', 'list_records', 'list_object_types',
  'list_boards', 'board_cards', 'list_users',
  'wiki_search', 'wiki_get',
  'create_record', 'update_record', 'add_comment', 'set_status', 'set_page',
  'place_on_board', 'set_assignees',
];

/** Инструменты, которые ассистент исполняет сам, ничего не спрашивая. */
const READ_TOOL_NAMES: readonly string[] = CHAT_ANALYSIS_READ_TOOLS;

/** Сколько символов аргумента показываем в описании действия. */
const ARG_CLIP = 80;

/** Инструменты чата в порядке объявления реестра. */
export function chatTools(): McpTool[] {
  return mcpTools.filter((t) => CHAT_TOOL_NAMES.includes(t.name));
}

/** Описания для провайдера: имя, назначение, схема аргументов. */
export function chatToolDefs(): ToolDef[] {
  return [
    ...chatTools().map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.inputSchema as unknown as Record<string, unknown>,
    })),
    CHAT_ANALYSIS_TOOL_DEF,
  ];
}

/**
 * Меняет ли инструмент данные.
 *
 * Незнакомое имя считаем записью намеренно: появится новый инструмент, а
 * список забудут дополнить — он попадёт под подтверждение, а не мимо него.
 */
export function isWriteTool(name: string): boolean {
  return name !== CHAT_ANALYSIS_TOOL_NAME && !READ_TOOL_NAMES.includes(name);
}

/** Найти инструмент чата по имени. */
export function findChatTool(name: string): McpTool | undefined {
  return chatTools().find((t) => t.name === name);
}

/** Выполнить инструмент под правами человека, от чьего имени идёт разговор. */
export async function runChatTool(
  name: string,
  args: Record<string, unknown>,
  viewer: Viewer,
): Promise<unknown> {
  const tool = findChatTool(name);
  if (!tool) {
    const msg = requestLocale() === 'en' ? `Unknown tool: ${name}` : `Неизвестный инструмент: ${name}`;
    throw Object.assign(new Error(msg), { status: 400 });
  }
  return tool.handler(normalizeToolArguments(args, tool.inputSchema), viewer);
}

/**
 * Описать действие человеческим языком — это подпись на кнопке подтверждения.
 *
 * Человек соглашается не с вызовом инструмента, а с поступком: «создать задачу
 * "Починить панель"». Имя инструмента и JSON аргументов ему ничего не говорят.
 */
export function describeAction(name: string, args: Record<string, unknown>): string {
  const str = (key: string): string => clip(String(args[key] ?? '').trim());
  const rec = (key: string): string => String(args[key] ?? '').trim();

  if (requestLocale() === 'en') {
    switch (name) {
      case 'create_record':
        return args.objectTypeKey === 'task' ? `Create task "${str('title')}"`
          : `Create record "${str('title')}" (type: ${rec('objectTypeKey') || 'unspecified'})`;
      case 'update_record':
        return `Update record #${rec('id')}${args.title ? `: new title "${str('title')}"` : ''}`;
      case 'add_comment':
        return `Add comment to record #${rec('recordId')}: "${str('text')}"`;
      case 'set_status':
        return `Move record #${rec('recordId')} to status "${rec('statusKey')}"`;
      case 'set_page':
        return `Update description of record #${rec('recordId')}`;
      case 'place_on_board':
        return `Place record #${rec('recordId')} on board in column #${rec('columnId')}`;
      case 'set_assignees':
        return `Update assignees of record #${rec('recordId')}`;
      default:
        return `Run action ${name}`;
    }
  }

  switch (name) {
    case 'create_record':
      return args.objectTypeKey === 'task' ? `Создать задачу «${str('title')}»`
        : `Создать запись «${str('title')}» (тип: ${rec('objectTypeKey') || 'не указан'})`;
    case 'update_record':
      return `Изменить запись #${rec('id')}${args.title ? `: новый заголовок «${str('title')}»` : ''}`;
    case 'add_comment':
      return `Написать в ленту записи #${rec('recordId')}: «${str('text')}»`;
    case 'set_status':
      return `Перевести запись #${rec('recordId')} в статус «${rec('statusKey')}»`;
    case 'set_page':
      return `Заменить описание записи #${rec('recordId')}`;
    case 'place_on_board':
      return `Положить запись #${rec('recordId')} на доску в колонку #${rec('columnId')}`;
    case 'set_assignees':
      return `Назначить исполнителей записи #${rec('recordId')}`;
    default:
      return `Выполнить действие ${name}`;
  }
}

/** Подрезать длинный аргумент: смысл виден в первых словах. */
function clip(value: string): string {
  return value.length > ARG_CLIP ? `${value.slice(0, ARG_CLIP).trimEnd()}…` : value;
}
