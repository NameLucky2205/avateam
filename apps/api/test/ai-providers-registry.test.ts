import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachSession } from '../src/auth/middleware.js';
import { createSession } from '../src/auth/sessions.js';
import { bypassQuery, runWithAccount } from '../src/db.js';
import { logger } from '../src/logger.js';
import {
  ensureEnvImported, invalidateProviderCache, resolveProviderDetailed,
} from '../src/ai/providers-registry.js';
import { aiProvidersRouter } from '../src/ai/providers-routes.js';
import { aiRouter, runAgent, runAiAgent } from '../src/ai/agents.js';

const SLOW = { timeout: 60_000 };
const mark = 'qa-ai-providers-' + Date.now();
const SECRET = 'sk-qa-secret-' + Date.now();

let accA = 0;
let accB = 0;
let ownerA = 0;
let adminA = 0;
let memberA = 0;
let ownerB = 0;
const sessions = new Map<number, string>();
let server: Server;
let baseUrl = '';

async function insertId(sql: string, args: unknown[]): Promise<number> {
  const res = await bypassQuery<{ id: number }>(sql + ' RETURNING id', args);
  return Number(res.rows[0]!.id);
}

async function apiReq(actorId: number, method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const token = sessions.get(actorId);
  if (token) headers.authorization = 'Bearer ' + token;
  return fetch(baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = ['AI_PROVIDER', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_PROVIDER_ALLOWLIST', 'AI_PANTHEON_HOSTS', 'AI_TIMEOUT_MS', 'AI_DISABLE_THINKING'];

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  accA = await insertId('INSERT INTO accounts(name) VALUES($1)', [mark + '-a']);
  accB = await insertId('INSERT INTO accounts(name) VALUES($1)', [mark + '-b']);
  const mk = (name: string, role: string, acc: number) =>
    insertId('INSERT INTO users(account_id, login, name, role, kind) VALUES($1,$2,$3,$4,$5)', [acc, mark + '-' + name, name, role, 'staff']);
  ownerA = await mk('ownerA', 'owner', accA);
  adminA = await mk('adminA', 'admin', accA);
  memberA = await mk('memberA', 'member', accA);
  ownerB = await mk('ownerB', 'owner', accB);
  for (const [acc, user] of [[accA, ownerA], [accA, adminA], [accA, memberA], [accB, ownerB]] as const) {
    sessions.set(user, await createSession(acc, user));
  }
  const app = express();
  app.use(express.json(), attachSession);
  app.use('/api', aiProvidersRouter);
  app.use('/api', aiRouter);
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = (err as { status?: number }).status ?? 500;
    res.status(status).json({ error: err instanceof Error ? err.message : 'Ошибка' });
  };
  app.use(errors);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = 'http://127.0.0.1:' + (typeof addr === 'object' && addr ? addr.port : 0) + '/api';
      resolve();
    });
  });
}, SLOW.timeout);

beforeEach(async () => {
  await bypassQuery('DELETE FROM ai_providers WHERE account_id = ANY($1::bigint[])', [[accA, accB]]);
  await bypassQuery('DELETE FROM ai_provider_env_imports WHERE account_id = ANY($1::bigint[])', [[accA, accB]]);
  await bypassQuery('UPDATE ai_agents SET ai_provider_id = NULL WHERE account_id = ANY($1::bigint[])', [[accA, accB]]);
  invalidateProviderCache();
  process.env.AI_PROVIDER = 'mock';
  delete process.env.AI_API_KEY;
  delete process.env.AI_PROVIDER_ALLOWLIST;
  delete process.env.AI_PANTHEON_HOSTS;
});

afterAll(async () => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
  vi.unstubAllGlobals();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  const accs = [accA, accB];
  await bypassQuery('DELETE FROM ai_agents WHERE account_id = ANY($1::bigint[])', [accs]);
  await bypassQuery('DELETE FROM ai_providers WHERE account_id = ANY($1::bigint[])', [accs]);
  await bypassQuery('DELETE FROM ai_provider_env_imports WHERE account_id = ANY($1::bigint[])', [accs]);
  await bypassQuery('DELETE FROM permission_audit WHERE account_id = ANY($1::bigint[])', [accs]);
  await bypassQuery('DELETE FROM sessions WHERE account_id = ANY($1::bigint[])', [accs]);
  await bypassQuery('DELETE FROM users WHERE account_id = ANY($1::bigint[])', [accs]);
  await bypassQuery('DELETE FROM accounts WHERE id = ANY($1::bigint[])', [accs]);
}, SLOW.timeout);

async function createAs(actor: number, body: Record<string, unknown>) {
  const res = await apiReq(actor, 'POST', '/ai/providers', body);
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

describe('реестр провайдеров ИИ (#784)', () => {
  it('ключ сохраняется, но не возвращается в ответах API и не пишется в журнал', SLOW, async () => {
    const logs: string[] = [];
    const spy = vi.spyOn(logger, 'info').mockImplementation(((...args: unknown[]) => { logs.push(JSON.stringify(args)); }) as never);
    const errSpy = vi.spyOn(logger, 'error').mockImplementation(((...args: unknown[]) => { logs.push(JSON.stringify(args)); }) as never);
    const created = await createAs(ownerA, {
      name: 'YAR', kind: 'yar', baseUrl: 'https://1.1.1.1/v1', model: 'yar-erp', apiKey: SECRET,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.keySet).toBe(true);
    expect(JSON.stringify(created.body)).not.toContain(SECRET);
    expect(created.body).not.toHaveProperty('apiKey');
    expect(created.body).not.toHaveProperty('key_encrypted');

    const list = await apiReq(adminA, 'GET', '/ai/providers');
    const listText = await list.text();
    expect(list.status).toBe(200);
    expect(listText).not.toContain(SECRET);
    expect(listText).toContain('"keySet":true');

    const stored = await bypassQuery<{ key_encrypted: string }>('SELECT key_encrypted FROM ai_providers WHERE id=$1', [created.body.id]);
    expect(stored.rows[0]!.key_encrypted.startsWith('enc:v1:')).toBe(true);
    expect(stored.rows[0]!.key_encrypted).not.toContain(SECRET);

    const audit = await bypassQuery<{ v: string }>(
      "SELECT coalesce(before_value::text,'') || coalesce(after_value::text,'') AS v FROM permission_audit WHERE account_id=$1 AND target=$2",
      [accA, 'ai-provider:' + created.body.id],
    );
    expect(audit.rows.map((r) => r.v).join('')).not.toContain(SECRET);
    expect(logs.join('')).not.toContain(SECRET);
    spy.mockRestore();
    errSpy.mockRestore();
  });

  it('чужой аккаунт не видит и не меняет провайдера', SLOW, async () => {
    const created = await createAs(ownerA, { name: 'A', kind: 'openai-compatible', baseUrl: 'https://1.0.0.1/v1', model: 'm' });
    const id = created.body.id;
    const listB = await (await apiReq(ownerB, 'GET', '/ai/providers')).json() as Array<{ id: number }>;
    expect(listB.some((p) => p.id === id)).toBe(false);
    expect((await apiReq(ownerB, 'PATCH', '/ai/providers/' + id, { name: 'hack' })).status).toBe(404);
    expect((await apiReq(ownerB, 'DELETE', '/ai/providers/' + id)).status).toBe(404);
    expect((await apiReq(ownerB, 'POST', '/ai/providers/' + id + '/test')).status).toBe(404);
    const row = await bypassQuery<{ name: string }>('SELECT name FROM ai_providers WHERE id=$1', [id]);
    expect(row.rows[0]!.name).toBe('A');
  });

  it('member получает 403 на чтение и изменение реестра', SLOW, async () => {
    expect((await apiReq(memberA, 'GET', '/ai/providers')).status).toBe(403);
    expect((await apiReq(memberA, 'POST', '/ai/providers', { name: 'x', kind: 'yar', baseUrl: 'https://9.9.9.9/v1', model: 'm' })).status).toBe(403);
    expect((await apiReq(memberA, 'GET', '/ai/providers/agents')).status).toBe(403);
  });

  it('SSRF: частный адрес отклоняется, адрес из allowlist проходит, стартовый адрес из окружения разрешён', SLOW, async () => {
    const denied = await createAs(ownerA, { name: 'local', kind: 'yar', baseUrl: 'http://127.0.0.1:18090/v1', model: 'yar' });
    expect(denied.status).toBe(400);
    const lan = await createAs(ownerA, { name: 'lan', kind: 'pantheon', baseUrl: 'http://10.200.0.15/llm/v1', model: 'main' });
    expect(lan.status).toBe(400);

    process.env.AI_PROVIDER_ALLOWLIST = 'http://127.0.0.1:18090/v1';
    const allowed = await createAs(ownerA, { name: 'tunnel', kind: 'yar', baseUrl: 'http://127.0.0.1:18090/v1', model: 'yar' });
    expect(allowed.status).toBe(201);
    const otherPort = await createAs(ownerA, { name: 'other', kind: 'yar', baseUrl: 'http://127.0.0.1:9999/v1', model: 'yar' });
    expect(otherPort.status).toBe(400);
  });

  it('перенос AI_* из окружения идемпотентен и сохраняет Pantheon на частном адресе', SLOW, async () => {
    process.env.AI_PROVIDER = 'openai-compatible';
    process.env.AI_API_KEY = SECRET;
    process.env.AI_BASE_URL = 'http://10.200.0.15/pantheon/v1';
    process.env.AI_MODEL = 'main';
    await runWithAccount(accA, async () => {
      await ensureEnvImported(accA);
      await ensureEnvImported(accA);
    });
    invalidateProviderCache(accA);
    await bypassQuery('DELETE FROM ai_provider_env_imports WHERE account_id=$1 AND false', [accA]);
    await runWithAccount(accA, () => ensureEnvImported(accA));
    const rows = await bypassQuery<{ kind: string; base_url: string; model: string; is_default: boolean; from_env: boolean; is_external: boolean; key_encrypted: string }>(
      'SELECT kind, base_url, model, is_default, from_env, is_external, key_encrypted FROM ai_providers WHERE account_id=$1', [accA],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]).toMatchObject({
      kind: 'pantheon', base_url: 'http://10.200.0.15/pantheon/v1', model: 'main', is_default: true, from_env: true, is_external: false,
    });
    expect(rows.rows[0]!.key_encrypted).not.toContain(SECRET);

    const list = await (await apiReq(ownerA, 'GET', '/ai/providers')).json() as Array<{ id: number; keySet: boolean; fromEnv: boolean }>;
    expect(list[0]).toMatchObject({ keySet: true, fromEnv: true });

    // Смена baseUrl у стартовой записи снимает флаг fromEnv, чтобы нельзя было обойти SSRF позже.
    const patched = await apiReq(ownerA, 'PATCH', '/ai/providers/' + list[0]!.id, { baseUrl: 'https://1.1.1.1/v1' });
    expect(patched.status).toBe(200);
    const patchedBody = await patched.json() as { fromEnv: boolean; baseUrl: string };
    expect(patchedBody).toMatchObject({ fromEnv: false, baseUrl: 'https://1.1.1.1/v1' });
    const privRetry = await apiReq(ownerA, 'PATCH', '/ai/providers/' + list[0]!.id, { baseUrl: 'http://10.200.0.15/pantheon/v1' });
    expect(privRetry.status).toBe(400);

    // Удалённая стартовая запись не появляется снова.
    await bypassQuery('DELETE FROM ai_providers WHERE account_id=$1', [accA]);
    invalidateProviderCache(accA);
    await runWithAccount(accA, () => ensureEnvImported(accA));
    const again = await bypassQuery('SELECT id FROM ai_providers WHERE account_id=$1', [accA]);
    expect(again.rowCount).toBe(0);
  });

  it('ассистент берёт модель и параметры из реестра, привязка агента важнее умолчания', SLOW, async () => {
    const def = await createAs(ownerA, {
      name: 'default', kind: 'openai-compatible', baseUrl: 'https://8.8.8.8/v1', model: 'model-default',
      apiKey: SECRET, params: { temperature: 0.2, max_tokens: 321, enable_thinking: false }, isDefault: true,
    });
    expect(def.status).toBe(201);
    const alt = await createAs(ownerA, {
      name: 'agent-model', kind: 'yar', baseUrl: 'https://1.1.1.1/v1', model: 'yar-agent', apiKey: 'other-key',
      params: { temperature: 0.7, max_tokens: 111 },
    });
    const agentId = await insertId(
      'INSERT INTO ai_agents(account_id, name, system_prompt) VALUES ($1,$2,$3)', [accA, mark + '-agent', 'Ты помощник.'],
    );
    expect((await apiReq(ownerA, 'PUT', '/ai/providers/agents/' + agentId, { providerId: alt.body.id })).status).toBe(200);

    const sent: Array<{ url: string; body: Record<string, unknown>; auth: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(baseUrl) || u.includes('/api/ai/providers')) return realFetch(url, init);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      sent.push({ url: u, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>, auth: headers.authorization ?? '' });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Ответ.' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    await runWithAccount(accA, () => runAiAgent('Привет', { userId: ownerA, role: 'owner', isStaff: true }));
    expect(sent[0]?.url).toBe('https://8.8.8.8/v1/chat/completions');
    expect(sent[0]?.body.model).toBe('model-default');
    expect(sent[0]?.body.temperature).toBe(0.2);
    expect(sent[0]?.body.max_tokens).toBe(321);
    expect(sent[0]?.body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(sent[0]?.auth).toBe('Bearer ' + SECRET);

    sent.length = 0;
    await runWithAccount(accA, () => runAiAgent('Привет', { userId: ownerA, role: 'owner', isStaff: true }, { agentId }));
    expect(sent[0]?.url).toBe('https://1.1.1.1/v1/chat/completions');
    expect(sent[0]?.body.model).toBe('yar-agent');
    expect(sent[0]?.body.temperature).toBe(0.5); // #624: температура агента (по умолчанию 0.5) важнее параметра провайдера
    expect(sent[0]?.body.max_tokens).toBe(111);

    const resolved = await runWithAccount(accA, () => resolveProviderDetailed({}));
    expect(resolved.row?.model).toBe('model-default');
  });

  it('model и temperature агента доходят до провайдера (#624)', SLOW, async () => {
    const def = await createAs(ownerA, {
      name: 'default', kind: 'openai-compatible', baseUrl: 'https://8.8.8.8/v1', model: 'model-default',
      apiKey: SECRET, params: { temperature: 0.2 }, isDefault: true,
    });
    expect(def.status).toBe(201);
    const agentId = await insertId(
      'INSERT INTO ai_agents(account_id, name, system_prompt, model, temperature) VALUES ($1,$2,$3,$4,$5)',
      [accA, mark + '-model', 'Ты помощник.', 'agent-saved-model', 1.1],
    );
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(baseUrl) || u.includes('/api/ai/providers')) return realFetch(url, init);
      sent.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Ответ.' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    await runWithAccount(accA, () => runAiAgent('Привет', { userId: ownerA, role: 'owner', isStaff: true }, { agentId }));
    expect(sent[0]?.model).toBe('agent-saved-model');
    expect(sent[0]?.temperature).toBe(1.1);
  });

  it('«Мок» агента сохраняется через API и не уходит к реальному провайдеру (#626)', SLOW, async () => {
    const def = await createAs(ownerA, {
      name: 'default', kind: 'openai-compatible', baseUrl: 'https://8.8.8.8/v1', model: 'model-default',
      apiKey: SECRET, isDefault: true,
    });
    expect(def.status).toBe(201);
    const stored = async (id: number) =>
      (await bypassQuery<{ provider: string | null }>('SELECT provider FROM ai_agents WHERE id=$1', [id])).rows[0]?.provider;

    const created = await apiReq(ownerA, 'POST', '/ai/agents', { name: mark + '-mock-api', provider: 'mock', toolsEnabled: true });
    expect(created.status).toBe(201);
    const createdBody = await created.json() as { id: number; provider: string | null };
    const agentId = Number(createdBody.id);
    expect(createdBody.provider).toBe('mock');
    expect(await stored(agentId)).toBe('mock');

    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(baseUrl)) return realFetch(url, init);
      sent.push(u);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Ответ реальной модели.' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    const viewer = { userId: ownerA, role: 'owner' as const, isStaff: true };
    const result = await runWithAccount(accA, () => runAiAgent('Привет', viewer, { agentId }));
    await runWithAccount(accA, () => runAgent(agentId, { prompt: 'Привет', viewer }));
    expect(sent).toEqual([]);
    expect(result.text ?? '').not.toBe('');

    const reset = await apiReq(ownerA, 'PATCH', '/ai/agents/' + agentId, { provider: null });
    expect(reset.status).toBe(200);
    expect(await stored(agentId)).toBeNull();
    await runWithAccount(accA, () => runAiAgent('Привет', viewer, { agentId }));
    expect(sent).toEqual(['https://8.8.8.8/v1/chat/completions']);

    sent.length = 0;
    const patched = await apiReq(ownerA, 'PATCH', '/ai/agents/' + agentId, { provider: 'mock' });
    expect(patched.status).toBe(200);
    expect(await stored(agentId)).toBe('mock');
    await runWithAccount(accA, () => runAiAgent('Привет', viewer, { agentId }));
    expect(sent).toEqual([]);
  });

  it('профиль YAR отправляет ровно 19 инструментов и свою системную инструкцию', SLOW, async () => {
    const yar = await createAs(ownerA, {
      name: 'yar', kind: 'yar', baseUrl: 'https://1.1.1.1/v1', model: 'yar-erp', apiKey: SECRET, isDefault: true,
    });
    expect(yar.status).toBe(201);
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(baseUrl) || u.includes('/api/ai/providers')) return realFetch(url, init);
      sent.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Ответ.' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    await runWithAccount(accA, () => runAiAgent('Привет', { userId: ownerA, role: 'owner', isStaff: true }));
    const tools = sent[0]?.tools as Array<{ function: { name: string } }> | undefined;
    expect(tools).toHaveLength(19);
    const messages = sent[0]?.messages as Array<{ role: string; content: string }>;
    expect(messages[0]?.content.startsWith('Ты YAR ERP')).toBe(true);
    expect(sent[0]?.chat_template_kwargs).toEqual({ enable_thinking: false });
  });
});

const realFetch = globalThis.fetch;
