// MCP Code Mode (`POST /api/mcp?mode=code` и `X-MCP-Mode: code`):
//   • `tools/list` отдаёт строго 2 инструмента (`search_tools` и `execute`) — экономия >95% токенов;
//   • `search_tools` находит только разрешённые ключу и редакции инструменты (и навыки при наличии);
//   • `execute` исполняет JS-скрипт в изолированной QuickJS-WASM песочнице с мостом `erp.call(...)`,
//     проходящим через единый конвейер `invokeMcpTool` (редакция, политика ключа, RBAC, RLS,
//     идемпотентность и аудит `mcp_action_log`), плюс безопасный режим `dryRun: true`.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request } from 'express';
import { t, type Locale } from '@avateam/shared';
import { requestLocale } from '../client-locale.js';
import { log } from '../logger.js';
import { getEditionPlugin } from '../edition/loader.js';
import type { EditionPlugin } from '../edition/contract.js';
import type { Viewer } from '../records.js';
import {
  asObject,
  InvalidToolArgs,
  optionalBoolean,
  optionalLimit,
  optionalNumber,
  optionalString,
  requireString,
  type JsonSchema,
} from './args.js';
import { findTool, tools } from './tools.js';
import { keyAllowsTool, READ_ONLY_KEY_TOOL_SET } from './key-policy.js';
import { toolSupportsDryRun } from './idempotency.js';
import { RPC_METHOD_NOT_FOUND } from './errors.js';
import {
  extractActionRecordId,
  recordMcpAction,
  sanitizeActionSummary,
} from './action-log.js';
import {
  runCodeInSandbox,
  SANDBOX_DEFAULTS,
  SandboxError,
  type RunCodeSandboxResult,
  type SandboxSkillHost,
} from './code-sandbox.js';
import {
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  normalizeSearchText,
  searchMcpTools,
  tokenizeSearchQuery,
  type SearchMcpToolsOptions,
  type SearchMcpToolsResult,
} from './code-search.js';
import {
  invokeMcpTool,
  type InvokeMcpToolOptions,
  type InvokeMcpToolResult,
} from './invoke-tool.js';

const lg = log('mcp-code-mode');

export interface CodeModeToolDef {
  readonly name: 'search_tools' | 'execute';
  readonly description: string;
  readonly inputSchema: JsonSchema;
}

/**
 * Строго 2 инструмента MCP Code Mode (~1.8 КБ JSON вместо ~70+ КБ полного каталога).
 * Не добавляются в `tools.ts`, чтобы не менять политику ключей и классификатор категорий.
 */
export function getCodeModeToolDefs(locale: Locale = requestLocale()): CodeModeToolDef[] {
  return [
    {
      name: 'search_tools',
      description: t(
        'Поиск доступных MCP-инструментов ERP (и сохранённых навыков) по запросу, группе или режиму чтения. Возвращает только разрешённые текущему ключу инструменты и их схемы.',
        undefined,
        locale,
      ),
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            maxLength: 200,
            description: t('Поисковый запрос (рус./лат., имя инструмента, категория или параметр)', undefined, locale),
          },
          group: {
            type: 'string',
            maxLength: 60,
            description: t('Группа: records, wiki, contracts, planning, agent, bugs, activity, mail, mail_rules', undefined, locale),
          },
          readOnlyOnly: {
            type: 'boolean',
            description: t('Только инструменты чтения без изменений в БД', undefined, locale),
          },
          includeSchema: {
            type: 'boolean',
            description: t('Включать inputSchema (по умолчанию true; false для краткого обзора)', undefined, locale),
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_SEARCH_LIMIT,
            description: t(
              'Максимум результатов (по умолчанию {v0}, до {v1})',
              { v0: DEFAULT_SEARCH_LIMIT, v1: MAX_SEARCH_LIMIT },
              locale,
            ),
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'execute',
      description: t(
        'Выполнить JS-скрипт в изолированной QuickJS-WASM песочнице. Доступны await erp.call(name, args), erp.tools, console.log и навыки erp.listSkills()/runSkill() при наличии. Фильтруйте и агрегируйте данные в JS перед return.',
        undefined,
        locale,
      ),
      inputSchema: {
        type: 'object',
        properties: {
          code: {
            type: 'string',
            minLength: 1,
            maxLength: SANDBOX_DEFAULTS.maxCodeBytes,
            description: t('Тело async JS-функции (поддерживает await и return)', undefined, locale),
          },
          dryRun: {
            type: 'boolean',
            description: t(
              'Режим проверки: чтение работает, write-инструменты с dry_run получают dry_run=true, прочие write блокируются (403)',
              undefined,
              locale,
            ),
          },
          timeoutMs: {
            type: 'integer',
            minimum: 100,
            maximum: SANDBOX_DEFAULTS.maxTimeoutMs,
            description: t(
              'Таймаут в мс (по умолчанию {v0}, до {v1})',
              { v0: SANDBOX_DEFAULTS.timeoutMs, v1: SANDBOX_DEFAULTS.maxTimeoutMs },
              locale,
            ),
          },
        },
        required: ['code'],
        additionalProperties: false,
      },
    },
  ];
}

export const CODE_MODE_TOOL_DEFS: readonly CodeModeToolDef[] = getCodeModeToolDefs('ru');

/** Краткая инструкция для системного контекста агента в `initialize` при активном Code Mode. */
export function getCodeModeInstructions(locale: Locale = requestLocale()): string {
  return [
    t('## Режим MCP Code Mode', undefined, locale),
    t('Вы подключены к AVATEAM MCP в режиме Code Mode (всего 2 инструмента: `search_tools` и `execute`).', undefined, locale),
    t('1. Для поиска инструментов и их точных схем вызывайте `search_tools` (пустой вызов покажет доступные группы; `query`/`group` вернут нужные `inputSchema`).', undefined, locale),
    t('2. Для выполнения цепочек запросов вызывайте `execute` и передавайте тело async JS-функции: используйте `await erp.call(toolName, args)` и `Promise.all(...)`, фильтруйте и агрегируйте массивы прямо в JS до `return` (лимиты: до 25 вызовов, 10 с по умолчанию / 30 с макс., ответ до 32 КБ).', undefined, locale),
    t('3. Для проверки сценария с изменениями передавайте `dryRun: true`: чтение выполнится, write-инструменты с поддержкой `dry_run` принудительно получат `dry_run: true`, остальные write-вызовы будут отклонены (403).', undefined, locale),
    t('4. Если в аккаунте подключены навыки, внутри `execute` доступны `await erp.listSkills()` и `await erp.runSkill(slug, input)`.', undefined, locale),
    t('5. Каждый вызов `erp.call(...)` проходит те же проверки редакции, политики ключа, RBAC, RLS, `idempotencyKey` и аудит в журнале действий, что и прямой MCP-вызов.', undefined, locale),
  ].join('\n');
}

export const CODE_MODE_INSTRUCTIONS = getCodeModeInstructions('ru');

/** Определить, запрошен ли режим MCP Code Mode (`?mode=code` или заголовок `X-MCP-Mode: code`). */
export function isCodeModeRequest(req: Pick<Request, 'query' | 'headers'>): boolean {
  const rawMode = req.query?.mode;
  if (typeof rawMode === 'string' && rawMode.trim().toLowerCase() === 'code') {
    return true;
  }
  if (Array.isArray(rawMode) && rawMode.some((v) => typeof v === 'string' && v.trim().toLowerCase() === 'code')) {
    return true;
  }
  const rawHeader = req.headers?.['x-mcp-mode'];
  if (typeof rawHeader === 'string' && rawHeader.trim().toLowerCase() === 'code') {
    return true;
  }
  if (Array.isArray(rawHeader) && rawHeader.some((v) => typeof v === 'string' && v.trim().toLowerCase() === 'code')) {
    return true;
  }
  return false;
}

// ─── Хук подключения сохранённых навыков (Stage 3) ────────────────────────────

export interface CodeModeSkillBridgeContext {
  acc: number;
  viewer: Viewer;
  allowedTools: readonly string[];
  apiKeyId: number | null;
  agentRunId: number | null;
  dryRun: boolean;
  callTool: (toolName: string, args: Record<string, unknown>) => Promise<unknown>;
}

export type CodeModeSkillBridgeFactory = (
  ctx: CodeModeSkillBridgeContext,
) => SandboxSkillHost | null | undefined;

let registeredSkillBridge: CodeModeSkillBridgeFactory | null = null;

/** Зарегистрировать фабрику моста навыков (`listSkills`/`runSkill`/`saveSkill`) для Code Mode. */
export function registerCodeModeSkillBridge(factory: CodeModeSkillBridgeFactory | null): void {
  registeredSkillBridge = factory;
}

/** Получить текущую фабрику моста навыков (или null, если навыки не подключены). */
export function getCodeModeSkillBridge(): CodeModeSkillBridgeFactory | null {
  return registeredSkillBridge;
}

// ─── search_tools ─────────────────────────────────────────────────────────────

export interface CodeModeSearchOptions {
  rawArgs: unknown;
  viewer: Viewer;
  acc: number;
  allowedTools: readonly string[];
  apiKeyId: number | null;
  agentRunId: number | null;
  edition?: Pick<EditionPlugin, 'isMcpToolAllowed'>;
  recordAction?: typeof recordMcpAction;
}

export interface CodeModeSearchResult extends SearchMcpToolsResult {
  skills?: unknown[];
}

function parseSearchArgs(rawArgs: unknown): SearchMcpToolsOptions {
  const obj = asObject(rawArgs ?? {});
  const query = optionalString(obj, 'query');
  if (query !== undefined && query.length > 200) {
    throw new InvalidToolArgs(t('Поле "query" длиннее 200 символов'));
  }
  const group = optionalString(obj, 'group');
  if (group !== undefined && group.length > 60) {
    throw new InvalidToolArgs(t('Поле "group" длиннее 60 символов'));
  }
  const readOnlyOnly = optionalBoolean(obj, 'readOnlyOnly');
  const includeSchema = optionalBoolean(obj, 'includeSchema');
  const limit = optionalLimit(obj, 'limit', DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);
  return { query, group, readOnlyOnly, includeSchema, limit };
}

function filterSkillsByQuery(rawSkills: unknown, query: string | undefined, limit: number): unknown[] {
  const list: unknown[] = Array.isArray(rawSkills)
    ? rawSkills
    : rawSkills && typeof rawSkills === 'object' && Array.isArray((rawSkills as { items?: unknown }).items)
      ? ((rawSkills as { items: unknown[] }).items)
      : [];
  if (list.length === 0) return [];

  const tokens = query?.trim() ? tokenizeSearchQuery(query) : [];
  if (tokens.length === 0) {
    return list.slice(0, limit);
  }

  return list
    .filter((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      const obj = entry as Record<string, unknown>;
      const haystackParts: string[] = [];
      for (const field of ['slug', 'title', 'name', 'description']) {
        if (typeof obj[field] === 'string') haystackParts.push(obj[field] as string);
      }
      if (Array.isArray(obj.tags)) {
        for (const tag of obj.tags) {
          if (typeof tag === 'string') haystackParts.push(tag);
        }
      }
      const haystack = normalizeSearchText(haystackParts.join(' '));
      return tokens.some((tok) => haystack.includes(tok));
    })
    .slice(0, limit);
}

/** Обработать вызов `search_tools` в MCP Code Mode с записью в журнал действий. */
export async function handleCodeModeSearchTools(opts: CodeModeSearchOptions): Promise<CodeModeSearchResult> {
  const startedAt = Date.now();
  const logAction = opts.recordAction ?? recordMcpAction;
  const edition = opts.edition ?? getEditionPlugin();

  try {
    const parsed = parseSearchArgs(opts.rawArgs);
    const result: CodeModeSearchResult = searchMcpTools(parsed, opts.allowedTools, edition);

    const bridgeFactory = registeredSkillBridge;
    if (bridgeFactory) {
      const bridge = bridgeFactory({
        acc: opts.acc,
        viewer: opts.viewer,
        allowedTools: opts.allowedTools,
        apiKeyId: opts.apiKeyId,
        agentRunId: opts.agentRunId,
        dryRun: true,
        callTool: async () => {
          throw Object.assign(new Error(t('Вызов инструментов недоступен внутри search_tools')), { status: 403 });
        },
      });
      if (bridge?.listSkills) {
        try {
          const rawSkills = await bridge.listSkills();
          result.skills = filterSkillsByQuery(rawSkills, parsed.query, parsed.limit ?? DEFAULT_SEARCH_LIMIT);
        } catch (skillErr) {
          lg.warn({ err: skillErr, acc: opts.acc }, 'failed to load skills in search_tools');
        }
      }
    }

    await logAction({
      accountId: opts.acc,
      userId: opts.viewer.userId,
      apiKeyId: opts.apiKeyId,
      agentRunId: opts.agentRunId,
      toolName: 'code_search_tools',
      recordId: null,
      status: 'ok',
      summary: sanitizeActionSummary('code_search_tools', {
        query: parsed.query,
        group: parsed.group,
        readOnlyOnly: parsed.readOnlyOnly,
        limit: parsed.limit,
        matched: result.totalMatched,
      }, { status: 'ok' }),
      durationMs: Date.now() - startedAt,
    });

    return result;
  } catch (err) {
    await logAction({
      accountId: opts.acc,
      userId: opts.viewer.userId,
      apiKeyId: opts.apiKeyId,
      agentRunId: opts.agentRunId,
      toolName: 'code_search_tools',
      recordId: null,
      status: 'error',
      summary: sanitizeActionSummary('code_search_tools', opts.rawArgs, { status: 'error', error: err }),
      durationMs: Date.now() - startedAt,
    });
    throw err;
  }
}

// ─── execute ──────────────────────────────────────────────────────────────────

export interface ExecuteCodeModeOptions {
  code: string;
  dryRun?: boolean;
  timeoutMs?: number;
  maxToolCalls?: number;
  maxResultBytes?: number;
  viewer: Viewer;
  acc: number;
  allowedTools: readonly string[];
  apiKeyId: number | null;
  agentRunId: number | null;
  idempotencyHeader?: string | null;
  edition?: Pick<EditionPlugin, 'isMcpToolAllowed'>;
  /** Переопределение для unit-тестов; по умолчанию используется единый `invokeMcpTool`. */
  invokeTool?: (opts: InvokeMcpToolOptions) => Promise<InvokeMcpToolResult>;
  /** Переопределение для unit-тестов; по умолчанию используется `recordMcpAction`. */
  recordAction?: typeof recordMcpAction;
}

export interface ExecuteCodeModeResult extends RunCodeSandboxResult {
  dryRun: boolean;
}

/**
 * Выполнить JS-скрипт MCP Code Mode в QuickJS-WASM песочнице.
 * Каждый `erp.call(toolName, args)` проходит через единый `invokeMcpTool` (с учётом `dryRun`).
 */
export async function executeCodeModeScript(opts: ExecuteCodeModeOptions): Promise<ExecuteCodeModeResult> {
  const startedAt = Date.now();
  const dryRun = opts.dryRun === true;
  const edition = opts.edition ?? getEditionPlugin();
  const invokeTool = opts.invokeTool ?? invokeMcpTool;
  const logAction = opts.recordAction ?? recordMcpAction;
  const codeBytes = typeof opts.code === 'string' ? Buffer.byteLength(opts.code, 'utf8') : 0;

  // Захватываем снимок всех активных ALS-контекстов (аккаунт, матрица прав, роль ключа),
  // чтобы каждый асинхронный колбэк из WASM гарантированно выполнялся в том же контексте.
  const runInAls = AsyncLocalStorage.snapshot();

  const accessibleToolNames = tools
    .filter((tool) => keyAllowsTool(opts.allowedTools, tool.name) && edition.isMcpToolAllowed(tool.name))
    .map((tool) => tool.name);

  const hostErrorRef: { current: { err: unknown; message: string } | null } = { current: null };
  const trackHostError = (err: unknown): never => {
    const message = err instanceof Error ? err.message : String(err);
    hostErrorRef.current = { err, message };
    throw err;
  };

  const callTool = async (toolName: string, args: Record<string, unknown>): Promise<unknown> =>
    runInAls(async () => {
      let effectiveArgs: Record<string, unknown> = args;

      if (dryRun) {
        // Сначала проверяем доступ редакции/ключа и существование инструмента:
        // для запрещённых/неизвестных инструментов делегируем в invokeTool, чтобы
        // не раскрывать поддержку dry_run и залогировать отказ стандартно.
        const allowedByEdition = edition.isMcpToolAllowed(toolName);
        const allowedByKey = keyAllowsTool(opts.allowedTools, toolName);
        const tool = allowedByEdition && allowedByKey ? findTool(toolName) : null;

        if (tool) {
          if (READ_ONLY_KEY_TOOL_SET.has(tool.name)) {
            effectiveArgs = args;
          } else if (toolSupportsDryRun(tool.inputSchema)) {
            effectiveArgs = { ...args, dry_run: true };
          } else {
            const dryRunErr = Object.assign(
              new Error(t('Инструмент "{v0}" не поддерживает dryRun=true — отмените dryRun после проверки', { v0: toolName })),
              {
                status: 403,
                code: 'dry_run_not_supported',
                hint: t('Инструмент "{v0}" изменяет данные без режима dry_run. Проверьте план действий и повторите execute с dryRun: false.', { v0: toolName }),
              },
            );
            await logAction({
              accountId: opts.acc,
              userId: opts.viewer.userId,
              apiKeyId: opts.apiKeyId,
              agentRunId: opts.agentRunId,
              toolName: tool.name,
              recordId: extractActionRecordId(tool.name, args),
              status: 'error',
              summary: sanitizeActionSummary(tool.name, args, { status: 'error', error: dryRunErr }),
              durationMs: 0,
            });
            trackHostError(dryRunErr);
          }
        }
      }

      try {
        // Вложенные вызовы внутри скрипта не наследуют внешний HTTP-заголовок Idempotency-Key,
        // чтобы несколько вызовов одного инструмента в скрипте не конфликтовали между собой;
        // агент может передать индивидуальный idempotencyKey в аргументах конкретного erp.call.
        const res = await invokeTool({
          toolName,
          rawArgs: effectiveArgs,
          viewer: opts.viewer,
          acc: opts.acc,
          allowedTools: opts.allowedTools,
          apiKeyId: opts.apiKeyId,
          agentRunId: opts.agentRunId,
          idempotencyHeader: null,
          edition,
        });
        return res.output;
      } catch (err) {
        return trackHostError(err);
      }
    });

  // Опциональный мост сохранённых навыков (регистрируется в Stage 3).
  let wrappedSkills: SandboxSkillHost | undefined;
  const bridgeFactory = registeredSkillBridge;
  if (bridgeFactory) {
    const rawBridge = bridgeFactory({
      acc: opts.acc,
      viewer: opts.viewer,
      allowedTools: opts.allowedTools,
      apiKeyId: opts.apiKeyId,
      agentRunId: opts.agentRunId,
      dryRun,
      callTool,
    });
    if (rawBridge) {
      wrappedSkills = {
        ...(rawBridge.listSkills
          ? { listSkills: () => runInAls(() => rawBridge.listSkills!().catch(trackHostError)) }
          : {}),
        ...(rawBridge.runSkill
          ? { runSkill: (slug, input) => runInAls(() => rawBridge.runSkill!(slug, input).catch(trackHostError)) }
          : {}),
        ...(rawBridge.saveSkill
          ? { saveSkill: (payload) => runInAls(() => rawBridge.saveSkill!(payload).catch(trackHostError)) }
          : {}),
      };
    }
  }

  try {
    const out = await runCodeInSandbox({
      code: opts.code,
      allowedToolNames: accessibleToolNames,
      callTool,
      skills: wrappedSkills,
      timeoutMs: opts.timeoutMs,
      maxToolCalls: opts.maxToolCalls,
      maxResultBytes: opts.maxResultBytes,
    });

    const status = dryRun ? 'dry_run' : 'ok';
    await logAction({
      accountId: opts.acc,
      userId: opts.viewer.userId,
      apiKeyId: opts.apiKeyId,
      agentRunId: opts.agentRunId,
      toolName: 'code_execute',
      recordId: null,
      status,
      summary: sanitizeActionSummary('code_execute', {
        dry_run: dryRun ? true : undefined,
        codeBytes,
        callsCount: out.stats.callsCount,
        resultBytes: out.stats.resultBytes,
      }, { status }),
      durationMs: Date.now() - startedAt,
    });

    return { ...out, dryRun };
  } catch (err) {
    // Если скрипт упал из-за неперехваченной хост-ошибки (403 tool_not_allowed,
    // 403 dry_run_not_supported, 402 edition_capability_required, 409 и т.п.),
    // пробрасываем исходную структурированную ошибку с правильным status/code.
    let effectiveErr: unknown = err;
    const lastHostError = hostErrorRef.current;
    if (
      err instanceof SandboxError
      && err.code === 'sandbox_runtime_error'
      && lastHostError
      && lastHostError.message.length > 0
      && err.message.includes(lastHostError.message)
    ) {
      effectiveErr = lastHostError.err;
    }

    await logAction({
      accountId: opts.acc,
      userId: opts.viewer.userId,
      apiKeyId: opts.apiKeyId,
      agentRunId: opts.agentRunId,
      toolName: 'code_execute',
      recordId: null,
      status: 'error',
      summary: sanitizeActionSummary('code_execute', {
        dry_run: dryRun ? true : undefined,
        codeBytes,
        timeoutMs: opts.timeoutMs,
      }, { status: 'error', error: effectiveErr }),
      durationMs: Date.now() - startedAt,
    });

    throw effectiveErr;
  }
}

// ─── Диспетчер tools/call для MCP Code Mode ──────────────────────────────────

export interface DispatchCodeModeToolCallOptions {
  toolName: string;
  rawArgs: unknown;
  viewer: Viewer;
  acc: number;
  allowedTools: readonly string[];
  apiKeyId: number | null;
  agentRunId: number | null;
  idempotencyHeader?: string | null;
}

function parseExecuteArgs(rawArgs: unknown): { code: string; dryRun: boolean; timeoutMs?: number } {
  const obj = asObject(rawArgs ?? {});
  const code = requireString(obj, 'code');
  const dryRun = optionalBoolean(obj, 'dryRun') ?? false;
  const timeoutMs = optionalNumber(obj, 'timeoutMs');
  if (timeoutMs !== undefined && timeoutMs <= 0) {
    throw new InvalidToolArgs(t('Поле "timeoutMs" должно быть положительным числом миллисекунд'));
  }
  return { code, dryRun, timeoutMs };
}

/**
 * Выполнить `tools/call` в режиме MCP Code Mode: принимает только `search_tools` и `execute`.
 */
export async function dispatchCodeModeToolCall(opts: DispatchCodeModeToolCallOptions): Promise<unknown> {
  if (opts.toolName === 'search_tools') {
    return handleCodeModeSearchTools({
      rawArgs: opts.rawArgs,
      viewer: opts.viewer,
      acc: opts.acc,
      allowedTools: opts.allowedTools,
      apiKeyId: opts.apiKeyId,
      agentRunId: opts.agentRunId,
    });
  }

  if (opts.toolName === 'execute') {
    let parsed: { code: string; dryRun: boolean; timeoutMs?: number };
    try {
      parsed = parseExecuteArgs(opts.rawArgs);
    } catch (parseErr) {
      await recordMcpAction({
        accountId: opts.acc,
        userId: opts.viewer.userId,
        apiKeyId: opts.apiKeyId,
        agentRunId: opts.agentRunId,
        toolName: 'code_execute',
        recordId: null,
        status: 'error',
        summary: sanitizeActionSummary('code_execute', { invalidArgs: true }, { status: 'error', error: parseErr }),
        durationMs: 0,
      });
      throw parseErr;
    }

    return executeCodeModeScript({
      code: parsed.code,
      dryRun: parsed.dryRun,
      timeoutMs: parsed.timeoutMs,
      viewer: opts.viewer,
      acc: opts.acc,
      allowedTools: opts.allowedTools,
      apiKeyId: opts.apiKeyId,
      agentRunId: opts.agentRunId,
      idempotencyHeader: opts.idempotencyHeader,
    });
  }

  const unknownErr = Object.assign(
    new Error(
      t(
        'В режиме MCP Code Mode доступны только инструменты "search_tools" и "execute" (получено: "{v0}"). Найдите инструмент через search_tools и вызовите его внутри execute через await erp.call("{v0}", args).',
        { v0: opts.toolName },
      ),
    ),
    {
      rpcCode: RPC_METHOD_NOT_FOUND,
      code: 'code_mode_tool_only',
      allowed: ['search_tools', 'execute'],
      hint: t('Используйте search_tools для поиска схем инструментов и execute для запуска JS-скрипта с await erp.call(name, args).'),
    },
  );
  await recordMcpAction({
    accountId: opts.acc,
    userId: opts.viewer.userId,
    apiKeyId: opts.apiKeyId,
    agentRunId: opts.agentRunId,
    toolName: opts.toolName,
    recordId: null,
    status: 'error',
    summary: sanitizeActionSummary(opts.toolName, opts.rawArgs, { status: 'error', error: unknownErr }),
    durationMs: 0,
  });
  throw unknownErr;
}
