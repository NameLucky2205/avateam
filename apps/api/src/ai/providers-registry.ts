import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { decryptSecret, encryptSecret } from '../security/crypto.js';
import { auditPermissionChange } from '../permission-context.js';
import { log } from '../logger.js';
import {
  createProviderFromConnection, getAiProvider, type AiProvider, type ProviderConnection,
} from './provider.js';
import { assertProviderUrlAllowed } from './provider-outbound.js';

// Реестр провайдеров ИИ (#784).
//
// Раньше модель была одна на сервер и жила в apps/api/.env: чтобы сменить её,
// нужно было править файл и перезапускать API. Теперь провайдеры хранятся в
// ai_providers по аккаунтам, а рантайм читает их оттуда. Кэш короткий и
// сверяется с версией в базе, поэтому правка в интерфейсе действует без
// перезапуска и во всех процессах (API и отдельный worker).

const lg = log('ai');

export const REGISTRY_KINDS = ['yar', 'pantheon', 'openai-compatible', 'openai', 'anthropic'] as const;
export type RegistryKind = (typeof REGISTRY_KINDS)[number];

export interface ProviderParams {
  temperature?: number;
  max_tokens?: number;
  /** Таймаут запроса, мс. */
  timeout?: number;
  enable_thinking?: boolean;
  tool_mode?: 'native' | 'text';
  /** Окно контекста модели, токенов. Для YAR по умолчанию 8192. */
  context_tokens?: number;
}

export interface ProviderRow {
  id: number;
  account_id: number;
  name: string;
  kind: RegistryKind;
  base_url: string;
  model: string;
  key_encrypted: string;
  params: ProviderParams;
  is_external: boolean;
  enabled: boolean;
  is_default: boolean;
  from_env: boolean;
  created_at: string;
  updated_at: string;
}

/** Ответ API: ключа нет, есть только признак «задан». */
export interface ProviderDto {
  id: number;
  name: string;
  kind: RegistryKind;
  baseUrl: string;
  model: string;
  keySet: boolean;
  params: ProviderParams;
  isExternal: boolean;
  enabled: boolean;
  isDefault: boolean;
  fromEnv: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderInput {
  name?: string;
  kind?: RegistryKind;
  baseUrl?: string;
  model?: string;
  /** undefined — не менять; '' — снять ключ. */
  apiKey?: string;
  params?: ProviderParams;
  isExternal?: boolean;
  enabled?: boolean;
  isDefault?: boolean;
}

const COLUMNS = `id, account_id, name, kind, base_url, model, key_encrypted, params, is_external, enabled,
  is_default, from_env, created_at, updated_at`;

function fail(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export function toDto(row: ProviderRow): ProviderDto {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    baseUrl: row.base_url,
    model: row.model,
    keySet: row.key_encrypted.length > 0,
    params: row.params ?? {},
    isExternal: row.is_external,
    enabled: row.enabled,
    isDefault: row.is_default,
    fromEnv: row.from_env,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** Снимок для аудита: без ключа и без шифротекста. */
function auditView(row: ProviderRow | undefined): Record<string, unknown> | null {
  if (!row) return null;
  return {
    name: row.name, kind: row.kind, baseUrl: row.base_url, model: row.model,
    keySet: row.key_encrypted.length > 0, params: row.params, isExternal: row.is_external,
    enabled: row.enabled, isDefault: row.is_default,
  };
}

// ─── Перенос AI_* из окружения ───────────────────────────────────────────────

function envFlag(name: string): boolean | undefined {
  const raw = (process.env[name] ?? '').trim().toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return undefined;
}

function isPrivateHostName(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    if (/^(10\.|127\.|192\.168\.|169\.254\.)/.test(host)) return true;
    const m = /^172\.(\d+)\./.exec(host);
    if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
    return false;
  } catch {
    return false;
  }
}

export interface EnvProviderSeed {
  name: string;
  kind: RegistryKind;
  baseUrl: string;
  model: string;
  apiKey: string;
  params: ProviderParams;
  isExternal: boolean;
}

/**
 * Каким был бы провайдер, если собрать его из окружения так же, как getAiProvider.
 * null — окружение означает мок (нет ключа или AI_PROVIDER=mock): переносить нечего.
 */
export function envProviderSeed(): EnvProviderSeed | null {
  const rawKind = (process.env.AI_PROVIDER ?? '').trim().toLowerCase();
  const apiKey = (process.env.AI_API_KEY ?? '').trim();
  if (rawKind === 'mock' || apiKey.length === 0) return null;
  const baseUrlEnv = (process.env.AI_BASE_URL ?? '').trim();
  const modelEnv = (process.env.AI_MODEL ?? '').trim();
  let kind: RegistryKind;
  if (rawKind === 'anthropic') kind = 'anthropic';
  else if (rawKind === 'openai') kind = 'openai';
  else if (rawKind === 'pantheon') kind = 'pantheon';
  else if (rawKind === 'yar') kind = 'yar';
  else if (rawKind === 'openai-compatible') kind = 'openai-compatible';
  else kind = baseUrlEnv ? 'openai-compatible' : 'openai';

  let baseUrl: string;
  let model: string;
  if (kind === 'anthropic') {
    baseUrl = 'https://api.anthropic.com/v1';
    model = modelEnv || 'claude-3-5-sonnet-latest';
  } else {
    baseUrl = baseUrlEnv || 'https://api.openai.com/v1';
    model = modelEnv || 'gpt-4o-mini';
  }
  const pantheonHosts = (process.env.AI_PANTHEON_HOSTS ?? '')
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  let baseHost = '';
  try {
    baseHost = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    baseHost = '';
  }
  const pantheon = kind === 'pantheon'
    || /pantheon/i.test(baseUrl)
    || (baseHost.length > 0 && pantheonHosts.includes(baseHost));
  if (pantheon && kind === 'openai-compatible') kind = 'pantheon';

  const params: ProviderParams = {};
  const timeout = Number((process.env.AI_TIMEOUT_MS ?? '').trim());
  if (Number.isFinite(timeout) && timeout > 0) params.timeout = timeout;
  const thinking = envFlag('AI_DISABLE_THINKING');
  if (kind !== 'anthropic' && kind !== 'openai') {
    // Как thinkingDisabled(): для совместимого шлюза рассуждения выключены, если не сказано иначе.
    params.enable_thinking = thinking === undefined ? false : !thinking;
  } else if (thinking !== undefined) {
    params.enable_thinking = !thinking;
  }
  // Pantheon отдаёт вызовы инструментов текстом.
  params.tool_mode = kind === 'pantheon' ? 'text' : 'native';

  const isExternal = kind === 'openai' || kind === 'anthropic' || !isPrivateHostName(baseUrl);
  return {
    name: pantheon ? 'Pantheon (из окружения сервера)' : 'Провайдер из окружения сервера',
    kind, baseUrl, model, apiKey, params,
    isExternal: pantheon ? false : isExternal,
  };
}

const importedAccounts = new Set<number>();

/**
 * Один раз на аккаунт перенести AI_* в стартовую запись. Идемпотентно:
 * отметка в ai_provider_env_imports ставится в той же транзакции, повторный
 * вызов (в том числе из другого процесса) ничего не добавляет.
 */
export async function ensureEnvImported(acc: number): Promise<void> {
  if (importedAccounts.has(acc)) return;
  const done = await pool.query('SELECT 1 FROM ai_provider_env_imports WHERE account_id=$1', [acc]);
  if (done.rowCount) {
    importedAccounts.add(acc);
    return;
  }
  const seed = envProviderSeed();
  await tx(async (db) => {
    const mark = await db.query(
      'INSERT INTO ai_provider_env_imports (account_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING account_id',
      [acc],
    );
    if (!mark.rowCount || !seed) return;
    const hasDefault = await db.query('SELECT 1 FROM ai_providers WHERE account_id=$1 AND is_default', [acc]);
    const row = await db.query<{ id: number }>(
      `INSERT INTO ai_providers
         (account_id, name, kind, base_url, model, key_encrypted, params, is_external, enabled, is_default, from_env)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,true,$9,true) RETURNING id`,
      [acc, seed.name, seed.kind, seed.baseUrl, seed.model, encryptSecret(seed.apiKey),
        JSON.stringify(seed.params), seed.isExternal, !hasDefault.rowCount],
    );
    await db.query('UPDATE ai_provider_env_imports SET provider_id=$2 WHERE account_id=$1', [acc, row.rows[0]?.id ?? null]);
    lg.info({ accountId: acc, kind: seed.kind, model: seed.model }, 'провайдер ИИ из окружения перенесён в реестр');
  });
  importedAccounts.add(acc);
}

// ─── Кэш с межпроцессной инвалидацией ────────────────────────────────────────

interface CacheEntry {
  checkedAt: number;
  version: string;
  rows: ProviderRow[];
  agents: Map<number, number | null>;
}
const cache = new Map<number, CacheEntry>();
/** Как часто процесс сверяет версию реестра с базой. */
const VERSION_TTL_MS = 2_000;

async function registryVersion(acc: number): Promise<string> {
  const r = await pool.query<{ v: string }>(
    `SELECT coalesce((SELECT max(updated_at)::text || ':' || count(*)::text FROM ai_providers WHERE account_id=$1), '0')
        || '|' || coalesce((SELECT md5(coalesce(string_agg(id::text || ':' || coalesce(ai_provider_id::text, ''), ',' ORDER BY id), ''))
                              FROM ai_agents WHERE account_id=$1), '0') AS v`,
    [acc],
  );
  return r.rows[0]?.v ?? '0';
}

async function loadAccount(acc: number): Promise<CacheEntry> {
  const now = Date.now();
  const cached = cache.get(acc);
  if (cached && now - cached.checkedAt < VERSION_TTL_MS) return cached;
  const version = await registryVersion(acc);
  if (cached && cached.version === version) {
    cached.checkedAt = now;
    return cached;
  }
  const rows = (await pool.query<ProviderRow>(
    `SELECT ${COLUMNS} FROM ai_providers WHERE account_id=$1 ORDER BY is_default DESC, name, id`, [acc],
  )).rows;
  const agents = new Map<number, number | null>();
  const agentRows = (await pool.query<{ id: number; ai_provider_id: number | null }>(
    'SELECT id, ai_provider_id FROM ai_agents WHERE account_id=$1', [acc],
  )).rows;
  for (const a of agentRows) agents.set(a.id, a.ai_provider_id);
  const entry: CacheEntry = { checkedAt: now, version, rows, agents };
  cache.set(acc, entry);
  return entry;
}

/** Сбросить кэш этого процесса после своей же правки: она действует сразу. */
export function invalidateProviderCache(acc?: number): void {
  if (acc == null) cache.clear();
  else cache.delete(acc);
  if (acc == null) importedAccounts.clear();
}

// ─── Выбор провайдера для рантайма ───────────────────────────────────────────

function decryptKey(row: ProviderRow): string {
  try {
    return decryptSecret(row.key_encrypted);
  } catch {
    // Сам ключ и шифротекст в журнал не попадают.
    lg.error({ providerId: row.id }, 'не удалось расшифровать ключ провайдера ИИ');
    return '';
  }
}

function connectionOf(row: ProviderRow): ProviderConnection {
  const kind: ProviderConnection['kind'] = row.kind === 'anthropic'
    ? 'anthropic'
    : row.kind === 'openai' ? 'openai' : 'openai-compatible';
  const p = row.params ?? {};
  return {
    kind,
    registryKind: row.kind,
    apiKey: decryptKey(row),
    baseUrl: row.base_url,
    model: row.model,
    trustedPrivate: row.from_env,
    ...(p.timeout ? { timeoutMs: p.timeout } : {}),
    ...(p.enable_thinking !== undefined ? { enableThinking: p.enable_thinking } : {}),
    ...(p.temperature !== undefined ? { temperature: p.temperature } : {}),
    ...(p.max_tokens !== undefined ? { maxTokens: p.max_tokens } : {}),
    ...(p.tool_mode ? { toolMode: p.tool_mode } : {}),
    ...(p.context_tokens !== undefined ? { contextTokens: p.context_tokens } : {}),
  };
}

export interface ResolvedProvider {
  provider: AiProvider;
  /** Запись реестра, если провайдер взят оттуда. */
  row: ProviderRow | null;
}

/**
 * Провайдер для запроса: привязанный к агенту → по умолчанию → окружение (прежнее поведение).
 * overrideKind — прежнее поле ai_agents.provider: 'mock' здесь не приходит, а вид
 * учитывается только когда реестр пуст.
 */
export async function resolveAiProvider(opts: { agentId?: number; providerKind?: string | null } = {}): Promise<AiProvider> {
  return (await resolveProviderDetailed(opts)).provider;
}

export async function resolveProviderDetailed(opts: { agentId?: number; providerKind?: string | null } = {}): Promise<ResolvedProvider> {
  const fallback = (): ResolvedProvider => ({ provider: getAiProvider({ provider: opts.providerKind ?? null }), row: null });
  // #626: явный «Мок» агента не должен уходить к провайдеру реестра или окружения.
  if ((opts.providerKind ?? '').trim().toLowerCase() === 'mock') {
    return { provider: getAiProvider({ provider: 'mock' }), row: null };
  }
  let acc: number;
  try {
    acc = await accountId();
    await ensureEnvImported(acc);
    const entry = await loadAccount(acc);
    let row: ProviderRow | undefined;
    if (opts.agentId != null) {
      const bound = entry.agents.get(opts.agentId);
      if (bound != null) row = entry.rows.find((r) => r.id === bound && r.enabled);
    }
    if (!row) row = entry.rows.find((r) => r.is_default && r.enabled);
    if (!row) return fallback();
    return { provider: createProviderFromConnection(connectionOf(row)), row };
  } catch (err) {
    // Реестр недоступен (например, миграция ещё не применена) — работаем как раньше, из окружения.
    lg.warn({ err: err instanceof Error ? err.message : String(err) }, 'реестр провайдеров ИИ недоступен, используется окружение');
    return fallback();
  }
}

/** Получить провайдер из реестра по его id (для eval-прогонов и сравнения моделей, #792). */
export async function resolveProviderById(id: number): Promise<ResolvedProvider | null> {
  const acc = await accountId();
  const row = await getRow(acc, id);
  if (!row) return null;
  return { provider: createProviderFromConnection(connectionOf(row)), row };
}

// ─── CRUD ───────────────────────────────────────────────────────────────────

export async function listProviders(): Promise<ProviderDto[]> {
  const acc = await accountId();
  await ensureEnvImported(acc);
  const rows = (await pool.query<ProviderRow>(
    `SELECT ${COLUMNS} FROM ai_providers WHERE account_id=$1 ORDER BY is_default DESC, name, id`, [acc],
  )).rows;
  return rows.map(toDto);
}

async function getRow(acc: number, id: number): Promise<ProviderRow | undefined> {
  return (await pool.query<ProviderRow>(
    `SELECT ${COLUMNS} FROM ai_providers WHERE account_id=$1 AND id=$2`, [acc, id],
  )).rows[0];
}

export async function getProvider(id: number): Promise<ProviderDto | null> {
  const acc = await accountId();
  const row = await getRow(acc, id);
  return row ? toDto(row) : null;
}

/** Строка с ключом — только для внутренних проверок связи. */
export async function getProviderRowInternal(id: number): Promise<ProviderRow | null> {
  const acc = await accountId();
  return (await getRow(acc, id)) ?? null;
}

export function internalKeyOf(row: ProviderRow): string {
  return decryptKey(row);
}

function validateParams(params: ProviderParams): ProviderParams {
  const out: ProviderParams = {};
  if (params.temperature !== undefined) {
    if (typeof params.temperature !== 'number' || params.temperature < 0 || params.temperature > 2) {
      throw fail(400, 'temperature должна быть числом 0..2');
    }
    out.temperature = params.temperature;
  }
  if (params.max_tokens !== undefined) {
    if (!Number.isSafeInteger(params.max_tokens) || params.max_tokens < 1 || params.max_tokens > 200_000) {
      throw fail(400, 'max_tokens должен быть целым числом от 1');
    }
    out.max_tokens = params.max_tokens;
  }
  if (params.timeout !== undefined) {
    if (!Number.isSafeInteger(params.timeout) || params.timeout < 1000 || params.timeout > 600_000) {
      throw fail(400, 'timeout должен быть от 1000 до 600000 мс');
    }
    out.timeout = params.timeout;
  }
  if (params.enable_thinking !== undefined) {
    if (typeof params.enable_thinking !== 'boolean') throw fail(400, 'enable_thinking должно быть булевым');
    out.enable_thinking = params.enable_thinking;
  }
  if (params.tool_mode !== undefined) {
    if (params.tool_mode !== 'native' && params.tool_mode !== 'text') throw fail(400, 'tool_mode: native или text');
    out.tool_mode = params.tool_mode;
  }
  if (params.context_tokens !== undefined) {
    if (!Number.isSafeInteger(params.context_tokens) || params.context_tokens < 1024 || params.context_tokens > 1_000_000) {
      throw fail(400, 'context_tokens должен быть целым числом от 1024');
    }
    out.context_tokens = params.context_tokens;
  }
  return out;
}

function defaultExternal(kind: RegistryKind): boolean {
  return kind === 'openai' || kind === 'anthropic';
}

export async function createProvider(input: ProviderInput): Promise<ProviderDto> {
  const acc = await accountId();
  await ensureEnvImported(acc);
  const name = (input.name ?? '').trim();
  if (!name) throw fail(400, 'Нужно название провайдера');
  const kind = input.kind;
  if (!kind || !REGISTRY_KINDS.includes(kind)) throw fail(400, 'Неизвестный вид провайдера');
  const baseUrl = (input.baseUrl ?? '').trim()
    || (kind === 'openai' ? 'https://api.openai.com/v1' : kind === 'anthropic' ? 'https://api.anthropic.com/v1' : '');
  if (!baseUrl) throw fail(400, 'Нужен адрес провайдера (base URL)');
  const model = (input.model ?? '').trim();
  if (!model) throw fail(400, 'Нужно имя модели');
  await assertProviderUrlAllowed(baseUrl);
  const params = validateParams(input.params ?? {});
  const key = (input.apiKey ?? '').trim();
  const id = await tx(async (db) => {
    const makeDefault = input.isDefault === true;
    if (makeDefault) {
      await db.query('UPDATE ai_providers SET is_default=false, updated_at=now() WHERE account_id=$1 AND is_default', [acc]);
    }
    const r = await db.query<{ id: number }>(
      `INSERT INTO ai_providers (account_id, name, kind, base_url, model, key_encrypted, params, is_external, enabled, is_default)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10) RETURNING id`,
      [acc, name, kind, baseUrl, model, key ? encryptSecret(key) : '', JSON.stringify(params),
        input.isExternal ?? defaultExternal(kind), input.enabled ?? true, makeDefault],
    );
    const newId = r.rows[0]!.id;
    await auditPermissionChange('ai_provider.created', `ai-provider:${newId}`, null,
      { name, kind, baseUrl, model, keySet: key.length > 0, isExternal: input.isExternal ?? defaultExternal(kind) }, db);
    return newId;
  });
  invalidateProviderCache(acc);
  const row = await getRow(acc, id);
  return toDto(row!);
}

export async function updateProvider(id: number, input: ProviderInput): Promise<ProviderDto> {
  const acc = await accountId();
  const before = await getRow(acc, id);
  if (!before) throw fail(404, 'Провайдер не найден');
  if (input.kind !== undefined && !REGISTRY_KINDS.includes(input.kind)) throw fail(400, 'Неизвестный вид провайдера');
  if (input.name !== undefined && !input.name.trim()) throw fail(400, 'Название провайдера не может быть пустым');
  if (input.baseUrl !== undefined) {
    if (!input.baseUrl.trim()) throw fail(400, 'Адрес провайдера не может быть пустым');
    // Адрес стартовой записи из окружения мог быть частным; менять его на другой частный нельзя.
    await assertProviderUrlAllowed(input.baseUrl.trim(), { trustedPrivate: before.from_env && input.baseUrl.trim() === before.base_url });
  }
  const params = input.params !== undefined ? validateParams(input.params) : undefined;
  await tx(async (db) => {
    if (input.isDefault === true) {
      await db.query('UPDATE ai_providers SET is_default=false, updated_at=now() WHERE account_id=$1 AND is_default AND id<>$2', [acc, id]);
    }
    const sets: string[] = ['updated_at=now()'];
    const args: unknown[] = [];
    const set = (col: string, value: unknown, cast = '') => {
      args.push(value);
      sets.push(`${col}=$${args.length}${cast}`);
    };
    if (input.name !== undefined) set('name', input.name.trim());
    if (input.kind !== undefined) set('kind', input.kind);
    if (input.baseUrl !== undefined) {
      const nextBaseUrl = input.baseUrl.trim();
      set('base_url', nextBaseUrl);
      if (before.from_env && nextBaseUrl !== before.base_url) {
        set('from_env', false);
      }
    }
    if (input.model !== undefined) set('model', input.model.trim());
    if (input.apiKey !== undefined) set('key_encrypted', input.apiKey.trim() ? encryptSecret(input.apiKey.trim()) : '');
    if (params !== undefined) set('params', JSON.stringify(params), '::jsonb');
    if (input.isExternal !== undefined) set('is_external', input.isExternal);
    if (input.enabled !== undefined) set('enabled', input.enabled);
    if (input.isDefault !== undefined) set('is_default', input.isDefault);
    args.push(acc, id);
    await db.query(
      `UPDATE ai_providers SET ${sets.join(', ')} WHERE account_id=$${args.length - 1} AND id=$${args.length}`, args,
    );
    const after = (await db.query<ProviderRow>(
      `SELECT ${COLUMNS} FROM ai_providers WHERE account_id=$1 AND id=$2`, [acc, id],
    )).rows[0];
    await auditPermissionChange('ai_provider.updated', `ai-provider:${id}`, auditView(before), auditView(after), db);
  });
  invalidateProviderCache(acc);
  return toDto((await getRow(acc, id))!);
}

export async function deleteProvider(id: number): Promise<void> {
  const acc = await accountId();
  const before = await getRow(acc, id);
  if (!before) throw fail(404, 'Провайдер не найден');
  await tx(async (db) => {
    await db.query('DELETE FROM ai_providers WHERE account_id=$1 AND id=$2', [acc, id]);
    await auditPermissionChange('ai_provider.deleted', `ai-provider:${id}`, auditView(before), null, db);
  });
  invalidateProviderCache(acc);
}

// ─── Привязка к агентам ─────────────────────────────────────────────────────

export interface AgentBinding {
  id: number;
  name: string;
  providerId: number | null;
}

export async function listAgentBindings(): Promise<AgentBinding[]> {
  const acc = await accountId();
  return (await pool.query<AgentBinding>(
    `SELECT id, name, ai_provider_id AS "providerId" FROM ai_agents WHERE account_id=$1 ORDER BY name, id`, [acc],
  )).rows;
}

export async function bindAgentProvider(agentId: number, providerId: number | null): Promise<AgentBinding> {
  const acc = await accountId();
  if (providerId != null && !(await getRow(acc, providerId))) throw fail(404, 'Провайдер не найден');
  const r = await pool.query<AgentBinding>(
    `UPDATE ai_agents SET ai_provider_id=$3 WHERE account_id=$1 AND id=$2
     RETURNING id, name, ai_provider_id AS "providerId"`,
    [acc, agentId, providerId],
  );
  if (!r.rowCount) throw fail(404, 'Агент не найден');
  await auditPermissionChange('ai_agent.provider_bound', `ai-agent:${agentId}`, null, { providerId });
  invalidateProviderCache(acc);
  return r.rows[0]!;
}
