import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { normalizeLocale, t, type Locale } from '@avateam/shared';
import { requireAuth, requireRole, viewerOf } from '../auth/middleware.js';
import { CLIENT_LOCALE_HEADER, requestLocale, runWithLocale } from '../client-locale.js';
import { runWithAccount } from '../db.js';
import { runWithPermissionRole } from '../permission-context.js';
import { authenticateApiKey, KEY_EXPIRED_MESSAGE } from './auth.js';
import { tools, findTool } from './tools.js';
import { createApiKey, extendApiKey, keyIdOf, listApiKeys, revokeApiKey, updateApiKeyTools } from './keys.js';
import { keyTtlSchema, ttlOf } from './key-expiry.js';
import { keyAllowsTool, keyToolCatalog, MAX_KEY_TOOLS, READ_ONLY_KEY_TOOL_SET } from './key-policy.js';
import { runWithActingRole } from '../auth/acting-role.js';
import { getAgentRules, saveAgentRules, MAX_RULES_LEN } from './agent-rules.js';
import { toolGuide } from './tool-guide.js';
import {
  mapRpcError,
  RPC_INTERNAL,
  RPC_INVALID_PARAMS,
  RPC_METHOD_NOT_FOUND,
  RPC_UNAUTHORIZED,
} from './errors.js';
import {
  extractIdempotencyKey,
  isEffectiveDryRun,
  runWithIdempotency,
  toolSupportsDryRun,
  withIdempotencySchema,
} from './idempotency.js';
import {
  DEFAULT_LOG_LIMIT,
  extractActionRecordId,
  listMcpActionLog,
  MAX_LOG_LIMIT,
  MCP_ACTION_STATUSES,
  parseAgentRunHeader,
  recordMcpAction,
  sanitizeActionSummary,
} from './action-log.js';
import type { Viewer } from '../records.js';
import { log } from '../logger.js';
import { makeLimiter } from '../security/rate-limit.js';
import { boundedArray } from '../security/bounded-array.js';
import { availableMcpTools } from './access-gate.js';
import { mcpAdminRouter } from './access-admin.js';
import { mcpRole } from './access-role.js';
import { getEditionPlugin } from '../edition/loader.js';

// HTTP-поверхность MCP-сервера AVATEAM.
//
//  • POST /api/mcp — ПУБЛИЧНЫЙ JSON-RPC 2.0 эндпоинт для внешних AI (Claude/Cursor).
//    Сам валидирует API-ключ (auth.ts) → Viewer; общий requireAuth-гейт его не
//    закрывает (роутер монтируется ДО гейта в server.ts). Без/с неверным ключом →
//    JSON-RPC error unauthorized.
//
//  • GET/POST/DELETE /api/mcp/keys — управление ключами ПОД сессией: каждый роут
//    обёрнут requireAuth (роутер публичный, поэтому защита — точечная). Viewer из
//    req.auth.

export const mcpRouter: express.Router = express.Router();
mcpRouter.use(mcpAdminRouter);

/** Дочерний логгер MCP-модуля. */
const lg = log('mcp');

// Rate-limit публичного JSON-RPC: не более 60 запросов с одного IP в минуту — анти-абьюз
// внешнего эндпоинта. Считается по IP ещё до разбора API-ключа. Управление ключами
// /mcp/keys — под сессией (requireAuth), его отдельно не лимитируем.
const mcpLimiter = makeLimiter(60_000, 60);

/** Пробрасывает ошибки async-обработчика в Express `next`. */
const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

// ─── JSON-RPC 2.0 ─────────────────────────────────────────────────────────────

// Серверинфо/возможности для MCP initialize.
const SERVER_INFO = { name: 'avateam-mcp', version: '1.0.0' } as const;
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

type RpcId = string | number | null;

interface RpcSuccess {
  jsonrpc: '2.0';
  id: RpcId;
  result: unknown;
}
interface RpcFailure {
  jsonrpc: '2.0';
  id: RpcId;
  error: { code: number; message: string; data?: unknown };
}

function ok(id: RpcId, result: unknown): RpcSuccess {
  return { jsonrpc: '2.0', id, result };
}
function err(id: RpcId, code: number, message: string, data?: unknown): RpcFailure {
  const error = data === undefined ? { code, message } : { code, message, data };
  return { jsonrpc: '2.0', id, error };
}

// Минимальная валидация конверта JSON-RPC. id допускаем строкой/числом/null.
const rpcEnvelopeSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
});

const toolsCallParamsSchema = z.object({
  name: z.string(),
  arguments: z.unknown().optional(),
});

/**
 * Recursively localize every string `description` property in a JSON Schema
 * tree via `t()` without mutating the source definitions in `tools.ts`.
 */
export function localizeSchemaDescriptions<T>(value: T, locale: Locale = requestLocale()): T {
  if (locale === 'ru' || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => localizeSchemaDescriptions(item, locale)) as unknown as T;
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(source)) {
    out[key] = key === 'description' && typeof val === 'string'
      ? t(val, undefined, locale)
      : localizeSchemaDescriptions(val, locale);
  }
  return out as T;
}

/** Описание инструмента для tools/list (без handler). */
export function toolListEntry(tool: (typeof tools)[number]) {
  const locale = requestLocale();
  const readOnly = READ_ONLY_KEY_TOOL_SET.has(tool.name);
  const schema = withIdempotencySchema(tool.inputSchema, readOnly);
  return {
    name: tool.name,
    description: t(tool.description, undefined, locale),
    inputSchema: localizeSchemaDescriptions(schema, locale),
  };
}

/**
 * Выполнить один JSON-RPC метод под viewer. Возвращает result либо бросает
 * ошибку с .rpcCode для маппинга. Тело уже разобрано как конверт.
 */
async function dispatch(
  method: string,
  params: unknown,
  viewer: Viewer,
  acc: number,
  allowedTools: string[],
  apiKeyId: number | null,
  agentRunId: number | null,
  idempotencyHeader?: string | null,
): Promise<unknown> {
  switch (method) {
    case 'initialize': {
      // instructions — то место протокола, куда клиент кладёт правила работы в
      // системный контекст модели. Отсюда любой подключённый агент — свой или
      // чужой — с первого вызова знает, как оформлять записи, и правила не
      // зависят от того, что у него написано в его собственном CLAUDE.md.
      // Правила — если включены; памятка по почте (tool-guide.ts) — если ключу почта разрешена.
      const rules = await getAgentRules(acc);
      const instructions = [rules.enabled ? rules.text : null, toolGuide(allowedTools)].filter(Boolean).join('\n\n');
      const requested = (params as { protocolVersion?: unknown } | null)?.protocolVersion;
      return {
        protocolVersion: PROTOCOL_VERSIONS.find(version => version === requested) ?? PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        ...(instructions ? { instructions } : {}),
      };
    }

    case 'ping':
      return {};

    case 'tools/list': {
      const edition = getEditionPlugin();
      return {
        tools: tools
          .filter(t => keyAllowsTool(allowedTools, t.name) && edition.isMcpToolAllowed(t.name))
          .map(toolListEntry),
      };
    }

    case 'tools/call': {
      const startedAt = Date.now();
      const parsed = toolsCallParamsSchema.safeParse(params);
      if (!parsed.success) {
        throw Object.assign(new Error(t('Неверные параметры tools/call')), { rpcCode: RPC_INVALID_PARAMS });
      }
      const calledToolName = parsed.data.name;
      const rawArgs = parsed.data.arguments;
      try {
        if (!getEditionPlugin().isMcpToolAllowed(calledToolName)) {
          throw Object.assign(
            new Error(t('Инструмент доступен в коммерческой редакции AVATEAM')),
            { status: 402, code: 'edition_capability_required' },
          );
        }
        if (!keyAllowsTool(allowedTools, calledToolName)) {
          throw Object.assign(new Error(t('Инструмент не разрешён для этого ключа')), { status: 403, code: 'tool_not_allowed' });
        }
        const tool = findTool(calledToolName);
        if (!tool) {
          throw Object.assign(new Error(t('Инструмент не найден: {tool}', { tool: calledToolName })), { rpcCode: RPC_METHOD_NOT_FOUND });
        }
        const { key, cleanArgs } = extractIdempotencyKey(rawArgs, idempotencyHeader);
        const effectiveDryRun = isEffectiveDryRun(tool.name, cleanArgs, toolSupportsDryRun(tool.inputSchema));
        const { output } = await runWithIdempotency({
          acc,
          userId: viewer.userId,
          toolName: tool.name,
          accessScope: String(apiKeyId) + ':' + viewer.role,
          key,
          cleanArgs,
          isDryRun: effectiveDryRun,
          readOnly: READ_ONLY_KEY_TOOL_SET.has(tool.name),
          execute: () => tool.handler(cleanArgs, viewer),
        });
        const status = effectiveDryRun ? 'dry_run' : 'ok';
        await recordMcpAction({
          accountId: acc,
          userId: viewer.userId,
          apiKeyId,
          agentRunId,
          toolName: tool.name,
          recordId: extractActionRecordId(tool.name, cleanArgs, output),
          status,
          summary: sanitizeActionSummary(tool.name, cleanArgs, { status }),
          durationMs: Date.now() - startedAt,
        });
        return toolCallResult(output);
      } catch (callErr) {
        await recordMcpAction({
          accountId: acc,
          userId: viewer.userId,
          apiKeyId,
          agentRunId,
          toolName: calledToolName,
          recordId: extractActionRecordId(calledToolName, rawArgs),
          status: 'error',
          summary: sanitizeActionSummary(calledToolName, rawArgs, { status: 'error', error: callErr }),
          durationMs: Date.now() - startedAt,
        });
        throw callErr;
      }
    }

    default:
      throw Object.assign(new Error(t('Метод не найден: {method}', { method })), { rpcCode: RPC_METHOD_NOT_FOUND });
  }
}

/**
 * Формат результата MCP tools/call: content[] + structuredContent. Спецификация
 * требует, чтобы structuredContent был объектом: массив (list_object_types) клиент
 * отбрасывал целиком как «malformed result». Не-объект оборачиваем в { result }.
 */
export function toolCallResult(output: unknown): {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
} {
  const isObject = typeof output === 'object' && output !== null && !Array.isArray(output);
  return {
    content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
    structuredContent: isObject ? (output as Record<string, unknown>) : { result: output },
  };
}

// События сервера по GET не поддерживаются. Для JSON-RPC используется POST с API-ключом.
mcpRouter.get('/mcp', (_req, res) => { res.set('Allow', 'POST').sendStatus(405); });
mcpRouter.post('/mcp', mcpLimiter, wrap(async (req, res) => {
  // Разбор конверта. id берём до проверок, чтобы вернуть его в ошибке.
  const envelope = rpcEnvelopeSchema.safeParse(req.body);
  if (!envelope.success) {
    res.status(200).json(err(null, RPC_INVALID_PARAMS, t('Неверный JSON-RPC-запрос')));
    return;
  }
  const id: RpcId = envelope.data.id ?? null;

  // Аутентификация по API-ключу. Нет/неверный ключ → JSON-RPC unauthorized.
  const check = await authenticateApiKey(req);
  if (!check.ok && check.reason === 'expired') {
    // Просроченный ключ — HTTP 401 с понятной причиной: клиент должен перестать
    // повторять запрос, а человек — увидеть, что ключ надо продлить, а не искать
    // опечатку (решение владельца от 16.10.2026, №60679).
    res.status(401).json(err(id, RPC_UNAUTHORIZED, t(KEY_EXPIRED_MESSAGE), { reason: 'key_expired', expiresAt: check.expiresAt }));
    return;
  }
  if (!check.ok) {
    res.status(200).json(err(id, RPC_UNAUTHORIZED, t('Неверный или отсутствующий API-ключ')));
    return;
  }
  const auth = check.auth;
  // Streamable HTTP без SSE. Уведомления не имеют id и ответа JSON-RPC.
  if (envelope.data.id === undefined && envelope.data.method.startsWith('notifications/')) {
    res.status(202).end();
    return;
  }

  const idempotencyHeader = req.header('idempotency-key') ?? req.header('x-idempotency-key') ?? null;
  const agentRunId = parseAgentRunHeader(req.header('x-agent-run-id'));
  const toolName = envelope.data.method === 'tools/call'
    && envelope.data.params
    && typeof envelope.data.params === 'object'
    && typeof (envelope.data.params as Record<string, unknown>).name === 'string'
    ? ((envelope.data.params as Record<string, unknown>).name as string)
    : undefined;

  try {
    // Аккаунт задаёт ключ, а не сессия: без runWithAccount у обработчика нет
    // контекста, accountId() не находит аккаунт и любой вызов инструмента
    // падает «Нет аккаунта — запустите seed». Тот же приём, что у приёма
    // входящих в server.ts.
    const headerLocale = normalizeLocale(req.get(CLIENT_LOCALE_HEADER));
    const effectiveLocale = headerLocale ?? auth.locale ?? requestLocale();
    const runDispatch = () =>
      runWithAccount(auth.accountId, () =>
        runWithPermissionRole(auth.viewer.userId, () =>
          runWithActingRole(auth.viewer, () => dispatch(
            envelope.data.method,
            envelope.data.params,
            auth.viewer,
            auth.accountId,
            auth.allowedTools,
            auth.apiKeyId ?? null,
            agentRunId,
            idempotencyHeader,
          ))));
    const result = await runWithLocale(effectiveLocale, runDispatch);
    res.status(200).json(ok(id, result));
  } catch (e) {
    const { code, message, data } = mapRpcError(e, { toolName });
    if (code === RPC_INTERNAL) lg.error({ err: e, toolName }, 'tools/call failed');
    res.status(200).json(err(id, code, message, data));
  }
}));

// ─── Управление ключами (под сессией) ─────────────────────────────────────────

const createKeySchema = keyTtlSchema.extend({
  name: z.string().min(1).max(200),
  roleLimit:z.enum(['member','admin']).optional(),
  allowedTools:boundedArray(z.string(), 200).optional(),
});

function personalViewer(req: Request): Viewer {
  const viewer = viewerOf(req);
  return { ...viewer, role: mcpRole(viewer.role, req.auth?.permissionRoleId) };
}


// Роутер MCP смонтирован ДО middleware, выставляющего контекст аккаунта,
// поэтому у запросов к api_keys его нет, а таблица под RLS: INSERT отбивался
// «new row violates row-level security policy». Аккаунт берём из сессии
// владельца ключа и заворачиваем работу с БД в runWithAccount — как и dispatch.
mcpRouter.get('/mcp/keys', requireAuth, wrap(async (req, res) => {
  const acc = req.auth!.accountId;
  res.json(await runWithAccount(acc, () => listApiKeys(viewerOf(req), acc)));
}));

mcpRouter.get('/mcp/key-tools', requireAuth, wrap(async (req,res) => {
  const allowed = await availableMcpTools(req.auth!.accountId, req.auth!.userId);
  const edition = getEditionPlugin();
  const locale = requestLocale();
  res.json(
    keyToolCatalog()
      .filter(entry => allowed.has(entry.name) && edition.isMcpToolAllowed(entry.name))
      .map(entry => (locale === 'ru'
        ? entry
        : {
          ...entry,
          description: t(entry.description, undefined, locale),
          groupName: t(entry.groupName, undefined, locale),
        })),
  );
}));

mcpRouter.post('/mcp/keys', requireAuth, wrap(async (req, res) => {
  const body = createKeySchema.parse(req.body ?? {});
  const acc = req.auth!.accountId;
  // Возвращает plaintext-токен ОДИН раз — клиент обязан его сохранить.
  res.set('Cache-Control', 'no-store');
  res.status(201).json(await runWithAccount(acc, () => createApiKey(personalViewer(req), body.name, acc, ttlOf(body),{
    roleLimit:body.roleLimit,allowedTools:body.allowedTools,
  })));
}));

// Продлить свой ключ — то же право, что и выдать: ключи пользователь ведёт сам.
// Ключи агентов продлевает администратор в карточке агента (admin.ts).
mcpRouter.post('/mcp/keys/:id/extend', requireAuth, wrap(async (req, res) => {
  const body = keyTtlSchema.parse(req.body ?? {});
  const acc = req.auth!.accountId;
  const viewer = viewerOf(req);
  res.json(await runWithAccount(acc, () => extendApiKey(acc, viewer.userId, keyIdOf(req.params.id), ttlOf(body))));
}));

// Сменить разрешённые инструменты своего ключа — то же право, что выдать и продлить.
// Токен, срок и роль ключа не меняются; чужой ключ → 404. runWithPermissionRole —
// чтобы в permission_audit записался автор правки.
const keyToolsSchema = z.object({ allowedTools: boundedArray(z.string(), MAX_KEY_TOOLS).refine(a => a.length > 0, 'Выберите хотя бы один инструмент') });

mcpRouter.patch('/mcp/keys/:id', requireAuth, wrap(async (req, res) => {
  const body = keyToolsSchema.parse(req.body ?? {});
  const acc = req.auth!.accountId;
  const viewer = viewerOf(req);
  const id = keyIdOf(req.params.id);
  res.json(await runWithAccount(acc, () => runWithPermissionRole(viewer.userId, () =>
    updateApiKeyTools(acc, viewer.userId, id, body.allowedTools))));
}));

mcpRouter.delete('/mcp/keys/:id', requireAuth, wrap(async (req, res) => {
  const acc = req.auth!.accountId;
  await runWithAccount(acc, () => revokeApiKey(viewerOf(req), Number(req.params.id), acc));
  res.json({ ok: true });
}));

// ─── Правила оформления для агентов (под сессией) ─────────────────────────────

// Читать может любой сотрудник — по этим правилам принимают работу агента.
// Менять — владелец и администратор: правила общие для всего аккаунта и
// действуют на каждый подключённый ключ.

const agentRulesSchema = z
  .object({
    enabled: z.boolean().optional(),
    text: z.string().max(MAX_RULES_LEN + 1000).optional(),
  })
  .refine((v) => v.enabled !== undefined || v.text !== undefined, {
    message: 'Нужно передать enabled и/или text',
  });

mcpRouter.get('/mcp/agent-rules', requireAuth, wrap(async (req, res) => {
  const acc = req.auth!.accountId;
  res.json(await runWithAccount(acc, () => getAgentRules(acc)));
}));

mcpRouter.put('/mcp/agent-rules', requireAuth, requireRole('owner', 'admin'), wrap(async (req, res) => {
  const patch = agentRulesSchema.parse(req.body ?? {});
  const acc = req.auth!.accountId;
  res.json(await runWithAccount(acc, () => saveAgentRules(acc, patch)));
}));

// ─── Журнал действий агента (под сессией, GitLab #458) ────────────────────────

const positiveIntQuery = z.coerce.number().int().positive().safe();
const isoDateQuery = z.string().trim().min(1).refine((v) => !Number.isNaN(Date.parse(v)), 'Некорректная дата ISO-8601')
  .transform((v) => new Date(v).toISOString());

const actionLogQuerySchema = z.object({
  mine: z.enum(['true','false']).optional(),
  beforeId: positiveIntQuery.optional(),
  apiKeyId: positiveIntQuery.optional(),
  userId: positiveIntQuery.optional(),
  agentRunId: positiveIntQuery.optional(),
  toolName: z.string().trim().min(1).max(120).optional(),
  status: z.enum(MCP_ACTION_STATUSES).optional(),
  recordId: positiveIntQuery.optional(),
  from: isoDateQuery.optional(),
  to: isoDateQuery.optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LOG_LIMIT).default(DEFAULT_LOG_LIMIT),
});

// Участник видит только свои ключи и прогоны (чужой userId → 403), администратор и владелец — весь аккаунт.
mcpRouter.get('/mcp/action-log', requireAuth, wrap(async (req, res) => {
  const { mine, ...filters } = actionLogQuerySchema.parse(req.query ?? {});
  const acc = req.auth!.accountId;
  const viewer = personalViewer(req);
  if (mine === 'true') filters.userId = viewer.userId;
  res.json(await runWithAccount(acc, () => listMcpActionLog(filters, viewer, acc)));
}));
