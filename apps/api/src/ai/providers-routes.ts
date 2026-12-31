import express, { type NextFunction, type Request, type Response } from 'express';
import { t } from '@avateam/shared';
import { requireRole } from '../auth/middleware.js';
import { makeLimiter } from '../security/rate-limit.js';
import { log } from '../logger.js';
import { providerHttp } from './provider.js';
import { assertProviderUrlAllowed, ProviderUrlError } from './provider-outbound.js';
import {
  bindAgentProvider, createProvider, deleteProvider, getProviderRowInternal, internalKeyOf,
  listAgentBindings, listProviders, REGISTRY_KINDS, updateProvider, type ProviderInput, type ProviderParams,
  type ProviderRow, type RegistryKind,
} from './providers-registry.js';

// Маршруты реестра провайдеров ИИ (#784). Все — только owner/admin: здесь
// хранятся ключи и решается, куда уходят данные. Ключ наружу не отдаётся.

const lg = log('ai');

export const aiProvidersRouter: express.Router = express.Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

const onlyAdmins = requireRole('owner', 'admin');
const testProviderLimiter = makeLimiter(60_000, 20);
const MAX_PROVIDER_TEST_TIMEOUT_MS = 30_000;

function positiveId(raw: string | undefined): number | null {
  if (!raw || !/^[1-9][0-9]*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function bodyOf(req: Request): Record<string, unknown> {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
}

function bad(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

/** Разобрать тело создания/изменения. partial — изменение: поля необязательны. */
function readInput(req: Request, partial: boolean): ProviderInput {
  const body = bodyOf(req);
  const input: ProviderInput = {};
  if ('name' in body || !partial) {
    if (typeof body.name !== 'string') throw bad('Нужно название провайдера');
    input.name = body.name;
  }
  if ('kind' in body || !partial) {
    if (typeof body.kind !== 'string' || !(REGISTRY_KINDS as readonly string[]).includes(body.kind)) {
      throw bad('Вид провайдера: yar, pantheon, openai-compatible, openai или anthropic');
    }
    input.kind = body.kind as RegistryKind;
  }
  if ('baseUrl' in body) {
    if (typeof body.baseUrl !== 'string') throw bad('Адрес провайдера должен быть строкой');
    input.baseUrl = body.baseUrl;
  }
  if ('model' in body || !partial) {
    if (typeof body.model !== 'string') throw bad('Нужно имя модели');
    input.model = body.model;
  }
  if ('apiKey' in body) {
    if (body.apiKey === null) input.apiKey = '';
    else if (typeof body.apiKey === 'string') input.apiKey = body.apiKey;
    else throw bad('Ключ должен быть строкой');
  }
  if ('params' in body) {
    if (!body.params || typeof body.params !== 'object' || Array.isArray(body.params)) throw bad('params должен быть объектом');
    input.params = body.params as ProviderParams;
  }
  for (const field of ['isExternal', 'enabled', 'isDefault'] as const) {
    if (field in body) {
      if (typeof body[field] !== 'boolean') throw bad(field + ' должно быть булевым');
      input[field] = body[field] as boolean;
    }
  }
  return input;
}

aiProvidersRouter.get('/ai/providers', onlyAdmins, wrap(async (_req, res) => {
  res.json(await listProviders());
}));

aiProvidersRouter.get('/ai/providers/agents', onlyAdmins, wrap(async (_req, res) => {
  res.json(await listAgentBindings());
}));

aiProvidersRouter.put('/ai/providers/agents/:agentId', onlyAdmins, wrap(async (req, res) => {
  const agentId = positiveId(req.params.agentId);
  if (agentId == null) return res.status(404).json({ error: t('Агент не найден') });
  const raw = bodyOf(req).providerId;
  let providerId: number | null;
  if (raw === null || raw === undefined) providerId = null;
  else if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) providerId = raw;
  else return res.status(400).json({ error: t('providerId должен быть числом или null') });
  res.json(await bindAgentProvider(agentId, providerId));
}));

aiProvidersRouter.post('/ai/providers', onlyAdmins, wrap(async (req, res) => {
  res.status(201).json(await createProvider(readInput(req, false)));
}));

aiProvidersRouter.patch('/ai/providers/:id', onlyAdmins, wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Провайдер не найден') });
  res.json(await updateProvider(id, readInput(req, true)));
}));

aiProvidersRouter.delete('/ai/providers/:id', onlyAdmins, wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Провайдер не найден') });
  await deleteProvider(id);
  res.json({ ok: true });
}));

// ─── «Проверить связь» ──────────────────────────────────────────────────────

export interface ProviderTestResult {
  ok: boolean;
  /** Модель, которую назвал сам провайдер (из /models или из ответа chat). */
  modelId: string | null;
  modelListed: boolean | null;
  modelsStatus: number | null;
  chatStatus: number | null;
  toolCalling: boolean | null;
  toolMode: 'native' | 'text' | null;
  latencyMs: number | null;
  error: string | null;
}

const TEST_TOOL = {
  type: 'function',
  function: {
    name: 'get_current_time',
    description: 'Вернуть текущее время',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
};

function authHeaders(row: ProviderRow, key: string): Record<string, string> {
  if (row.kind === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  return key ? { authorization: 'Bearer ' + key } : {};
}

async function call(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  timeoutMs: number,
  allowPrivate: boolean,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await providerHttp(url, { ...init, signal: controller.signal, allowPrivate });
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' ? v as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export async function testProvider(row: ProviderRow): Promise<ProviderTestResult> {
  const result: ProviderTestResult = {
    ok: false, modelId: null, modelListed: null, modelsStatus: null, chatStatus: null,
    toolCalling: null, toolMode: null, latencyMs: null, error: null,
  };
  const base = row.base_url.replace(/\/+$/, '');
  let allowPrivate = false;
  try {
    ({ allowPrivate } = await assertProviderUrlAllowed(base, { trustedPrivate: row.from_env }));
  } catch (err) {
    result.error = err instanceof ProviderUrlError ? err.message : 'Адрес провайдера запрещён';
    return result;
  }
  const key = internalKeyOf(row);
  const headers = authHeaders(row, key);
  const timeoutMs = Math.min(row.params?.timeout ?? MAX_PROVIDER_TEST_TIMEOUT_MS, MAX_PROVIDER_TEST_TIMEOUT_MS);

  // 1. Список моделей.
  try {
    const res = await call(base + '/models', { method: 'GET', headers }, timeoutMs, allowPrivate);
    result.modelsStatus = res.status;
    if (res.ok) {
      const data = parseJson(await res.text());
      const list = Array.isArray(data?.data) ? data!.data as Array<{ id?: unknown }> : [];
      const ids = list.map((m) => (typeof m?.id === 'string' ? m.id : '')).filter(Boolean);
      result.modelListed = ids.includes(row.model);
      if (result.modelListed) result.modelId = row.model;
      else if (ids.length === 1) result.modelId = ids[0]!;
    }
  } catch (err) {
    result.error = err instanceof Error && err.name === 'AbortError'
      ? 'Провайдер не ответил вовремя на запрос списка моделей'
      : 'Не удалось получить список моделей';
  }

  // 2. Пробный запрос с одним инструментом.
  const started = Date.now();
  try {
    let res;
    if (row.kind === 'anthropic') {
      res = await call(base + '/messages', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: row.model, max_tokens: 64,
          messages: [{ role: 'user', content: 'Вызови инструмент get_current_time.' }],
          tools: [{ name: TEST_TOOL.function.name, description: TEST_TOOL.function.description, input_schema: TEST_TOOL.function.parameters }],
        }),
      }, timeoutMs, allowPrivate);
    } else {
      const body: Record<string, unknown> = {
        model: row.model,
        max_tokens: 64,
        messages: [{ role: 'user', content: 'Вызови инструмент get_current_time.' }],
        tools: [TEST_TOOL],
      };
      if (row.params?.enable_thinking === false) body.chat_template_kwargs = { enable_thinking: false };
      res = await call(base + '/chat/completions', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, timeoutMs, allowPrivate);
    }
    result.latencyMs = Date.now() - started;
    result.chatStatus = res.status;
    const text = await res.text();
    if (!res.ok) {
      result.error = 'Пробный запрос отклонён: HTTP ' + res.status;
      return result;
    }
    const data = parseJson(text);
    if (typeof data?.model === 'string' && data.model) result.modelId = data.model;
    if (row.kind === 'anthropic') {
      const blocks = Array.isArray(data?.content) ? data!.content as Array<{ type?: string }> : [];
      result.toolCalling = blocks.some((b) => b?.type === 'tool_use');
      result.toolMode = result.toolCalling ? 'native' : null;
    } else {
      const choice = Array.isArray(data?.choices) ? (data!.choices as Array<{ message?: { content?: unknown; tool_calls?: unknown } }>)[0] : undefined;
      const calls = choice?.message?.tool_calls;
      const content = typeof choice?.message?.content === 'string' ? choice.message.content : '';
      if (Array.isArray(calls) && calls.length > 0) {
        result.toolCalling = true;
        result.toolMode = 'native';
      } else if (/<tool_call>|"name"\s*:/.test(content) && content.includes(TEST_TOOL.function.name)) {
        result.toolCalling = true;
        result.toolMode = 'text';
      } else {
        result.toolCalling = false;
      }
    }
    result.ok = true;
    result.error = null;
  } catch (err) {
    result.latencyMs = Date.now() - started;
    result.error = err instanceof Error && err.name === 'AbortError'
      ? 'Провайдер не ответил вовремя на пробный запрос'
      : 'Не удалось выполнить пробный запрос';
    lg.warn({ providerId: row.id, reason: err instanceof Error ? err.name : 'unknown' }, 'проверка связи с провайдером ИИ не удалась');
  }
  return result;
}

aiProvidersRouter.post('/ai/providers/:id/test', onlyAdmins, testProviderLimiter, wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Провайдер не найден') });
  const row = await getProviderRowInternal(id);
  if (!row) return res.status(404).json({ error: t('Провайдер не найден') });
  res.json(await testProvider(row));
}));
