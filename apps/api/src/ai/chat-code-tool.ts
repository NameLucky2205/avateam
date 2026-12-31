/**
 * Read-only аналитический инструмент `run_analysis` для встроенного ИИ-ассистента.
 *
 * Запускает JS-код модели внутри одноразовой изолированной QuickJS-WASM песочницы
 * (`../mcp/code-sandbox.js`) со строгим белым списком читающих инструментов.
 * Любые пишущие вызовы и рекурсивный вызов `run_analysis` отклоняются с 403.
 * Каждый внутренний `erp.call` выполняется под `viewer` спрашивающего пользователя
 * (полные RBAC + RLS) и собирает ссылки на записи/статьи БЗ для кликабельного ответа.
 */

import { i18n, t, type Locale } from '@avateam/shared';
import { runCodeInSandbox, SandboxError } from '../mcp/code-sandbox.js';
import { findTool } from '../mcp/tools.js';
import type { Viewer } from '../records.js';
import type { ToolDef } from './provider.js';
import { collectReferences, mergeReferences, type RecordReference } from './references.js';
import { normalizeToolArguments } from './tool-arguments.js';

export const CHAT_ANALYSIS_TOOL_NAME = 'run_analysis';

/** Строгий белый список read-only инструментов, доступных внутри `run_analysis`. */
export const CHAT_ANALYSIS_READ_TOOLS = [
  'search_records',
  'my_tasks',
  'get_record',
  'list_records',
  'list_object_types',
  'list_boards',
  'board_cards',
  'list_users',
  'wiki_search',
  'wiki_get',
] as const;

const CHAT_ANALYSIS_READ_TOOL_SET: ReadonlySet<string> = new Set(CHAT_ANALYSIS_READ_TOOLS);

const READ_ONLY_ERROR_MESSAGE = i18n('В аналитическом коде доступны только инструменты чтения');

export const CHAT_ANALYSIS_LIMITS = {
  timeoutMs: 8_000,
  maxToolCalls: 15,
  maxResultBytes: 16 * 1024,
  memoryLimitBytes: 32 * 1024 * 1024,
} as const;

export function getChatAnalysisToolDef(locale?: Locale): ToolDef {
  return {
    name: CHAT_ANALYSIS_TOOL_NAME,
    description: t(
      'Выполнить read-only аналитический JavaScript-код в изолированной песочнице для многошаговой аналитики, агрегаций, подсчётов, фильтрации и объединения данных по записям, доскам, базе знаний и пользователям. Внутри `code` (тело async-функции с `return`) вызывай `await erp.call(toolName, args)` ТОЛЬКО с инструментами чтения: {v0} (список доступен в `erp.tools`). Пишущие действия здесь строго запрещены — любые изменения данных предлагай обычными пишущими инструментами, чтобы человек подтвердил их.',
      { v0: CHAT_ANALYSIS_READ_TOOLS.join(', ') },
      locale,
    ),
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: t(
            'Тело async-функции на JavaScript (можно использовать await, Promise.all, console.log и return). Для чтения данных используй await erp.call(toolName, args) только с read-only инструментами.',
            undefined,
            locale,
          ),
        },
        purpose: {
          type: 'string',
          description: t('Краткое пояснение цели расчёта или выборки (опционально).', undefined, locale),
        },
      },
      required: ['code'],
    },
  };
}

export const CHAT_ANALYSIS_TOOL_DEF: ToolDef = {
  name: CHAT_ANALYSIS_TOOL_NAME,
  get description(): string {
    return getChatAnalysisToolDef().description;
  },
  get parameters(): Record<string, unknown> {
    return getChatAnalysisToolDef().parameters;
  },
};

export interface ChatAnalysisToolOutput {
  result: unknown;
  logs: string[];
  stats: {
    callsCount: number;
    durationMs: number;
  };
}

export interface ChatAnalysisToolResult {
  output: ChatAnalysisToolOutput;
  references: RecordReference[];
}

/**
 * Выполнить read-only аналитический код ассистента под правами `viewer`.
 */
export async function runChatAnalysisTool(
  args: Record<string, unknown>,
  viewer: Viewer,
): Promise<ChatAnalysisToolResult> {
  const normalized = normalizeToolArguments(args, CHAT_ANALYSIS_TOOL_DEF.parameters) as Record<string, unknown>;
  const code = typeof normalized?.code === 'string' ? normalized.code : '';
  if (!code.trim()) {
    throw new SandboxError(t('Передайте непустой JavaScript-код в параметре code'), 'sandbox_empty_code', 400);
  }

  const readOnlyErrorMessage = t(READ_ONLY_ERROR_MESSAGE);
  const collectedReferences: RecordReference[] = [];
  let policyViolation: SandboxError | null = null;

  try {
    const sandboxResult = await runCodeInSandbox({
      code,
      allowedToolNames: CHAT_ANALYSIS_READ_TOOLS,
      timeoutMs: CHAT_ANALYSIS_LIMITS.timeoutMs,
      maxToolCalls: CHAT_ANALYSIS_LIMITS.maxToolCalls,
      maxResultBytes: CHAT_ANALYSIS_LIMITS.maxResultBytes,
      memoryLimitBytes: CHAT_ANALYSIS_LIMITS.memoryLimitBytes,
      callTool: async (toolName, toolArgs) => {
        if (!CHAT_ANALYSIS_READ_TOOL_SET.has(toolName)) {
          policyViolation = new SandboxError(readOnlyErrorMessage, 'analysis_read_only_violation', 403);
          throw policyViolation;
        }
        const tool = findTool(toolName);
        if (!tool) {
          throw new SandboxError(t('Неизвестный инструмент чтения: {v0}', { v0: toolName }), 'analysis_unknown_tool', 400);
        }
        const out = await tool.handler(normalizeToolArguments(toolArgs, tool.inputSchema), viewer);
        collectedReferences.push(...collectReferences(toolName, out));
        return out;
      },
    });

    return {
      output: {
        result: sandboxResult.result,
        logs: sandboxResult.logs,
        stats: {
          callsCount: sandboxResult.stats.callsCount,
          durationMs: sandboxResult.durationMs,
        },
      },
      references: mergeReferences(collectedReferences),
    };
  } catch (err) {
    if (policyViolation && err instanceof Error && err.message.includes(readOnlyErrorMessage)) {
      throw policyViolation;
    }
    throw err;
  }
}
