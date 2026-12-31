// Журнал действий MCP-агентов (GitLab #458):
//   * recordMcpAction — best-effort запись каждого вызова tools/call (никогда не ломает выполнение);
//   * sanitizeActionSummary / scrubSensitiveText — строгая очистка от секретов, паролей,
//     API-ключей, заголовков авторизации, приватных ключей и тел писем;
//   * listMcpActionLog — чтение журнала с фильтрами и RBAC (участник видит только свои
//     ключи/прогоны, администратор и владелец — весь аккаунт);
//   * actionLogTools — MCP-инструмент list_mcp_action_log.
import { pool, type Db } from '../db.js';
import { log } from '../logger.js';
import { accountId } from '../metamodel.js';
import { isManagerRole } from '../record-rights.js';
import { displayNameSql } from '../user-name.js';
import type { Viewer } from '../records.js';
import {
  asObject,
  FORBIDDEN,
  InvalidToolArgs,
  optionalEnum,
  optionalId,
  optionalIsoDate,
  optionalLimit,
  optionalString,
  type McpTool,
} from './args.js';

const lg = log('mcp-action-log');

export const MCP_ACTION_STATUSES = ['ok', 'error', 'dry_run'] as const;
export type McpActionStatus = (typeof MCP_ACTION_STATUSES)[number];

export const MAX_SUMMARY_LEN = 1000;
export const DEFAULT_LOG_LIMIT = 50;
export const MAX_LOG_LIMIT = 200;

const SENSITIVE_KEY_RE =
  /passw|secret|token|api[_-]?key|auth(?:orization)?|cookie|credent|private[_-]?key|access[_-]?key|refresh[_-]?token|session|bearer|body|html|raw[_-]?email|text[_-]?body|mail[_-]?body|content[_-]?base64|data[_-]?base64|base64|imap|smtp|headers?|signature/i;

const MAIL_SAFE_KEYS: ReadonlySet<string> = new Set([
  'mailboxId',
  'folderId',
  'targetFolderId',
  'messageId',
  'messageIds',
  'ruleId',
  'action',
  'limit',
  'unreadOnly',
  'dry_run',
  'enabled',
]);

const GENERAL_PRIORITY_KEYS: readonly string[] = [
  'recordId',
  'id',
  'recordIds',
  'objectTypeKey',
  'projectId',
  'productId',
  'boardId',
  'columnId',
  'sprintId',
  'releaseId',
  'targetReleaseId',
  'pageId',
  'revisionId',
  'parentId',
  'statusKey',
  'action',
  'status',
  'points',
  'space',
  'archived',
  'dry_run',
  'name',
  'title',
  'version',
  'endsOn',
  'targetDate',
  'query',
  'limit',
];

/**
 * Вычистить из произвольной строки секреты, API-ключи, токены, заголовки авторизации и PEM-блоки.
 */
export function scrubSensitiveText(input: string): string {
  return input
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, '[REDACTED_KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]')
    .replace(/\bBasic\s+[A-Za-z0-9+/=]{6,}/gi, 'Basic [REDACTED]')
    .replace(/\bmcp_[A-Za-z0-9_-]{6,}/g, '[REDACTED_API_KEY]')
    .replace(/\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|glpat|xox[baprs])[-_][A-Za-z0-9_-]{6,}/gi, '[REDACTED_TOKEN]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(
      /\b(password|passwd|pwd|secret|token|api[_-]?key|x-api-key|authorization|cookie)\s*([:=])\s*(?:"[^"]*"|'[^']*'|\S+)/gi,
      '$1$2[REDACTED]',
    );
}

function summarizeScalar(value: unknown, maxLen = 80): string | null {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    const cleaned = scrubSensitiveText(value.replace(/\s+/g, ' ').trim());
    if (!cleaned) return null;
    return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
  }
  if (Array.isArray(value)) {
    return `[${value.length}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).filter((k) => !SENSITIVE_KEY_RE.test(k));
    return keys.length > 0 ? `{${keys.slice(0, 4).join(',')}${keys.length > 4 ? ',…' : ''}}` : '{…}';
  }
  return null;
}

/**
 * Построить безопасную текстовую сводку вызова MCP-инструмента.
 * Никогда не включает секреты, API-ключи, пароли, заголовки авторизации и тела писем.
 */
export function sanitizeActionSummary(
  toolName: string,
  args: unknown,
  opts: {
    status: McpActionStatus;
    error?: unknown;
    maxLen?: number;
  } = { status: 'ok' },
): string {
  const maxLen = Math.min(opts.maxLen ?? MAX_SUMMARY_LEN, 2000);
  const parts: string[] = [];
  const isMailTool = toolName.startsWith('mail_');

  if (args && typeof args === 'object' && !Array.isArray(args)) {
    const obj = args as Record<string, unknown>;
    const seen = new Set<string>();
    const orderedKeys = [
      ...GENERAL_PRIORITY_KEYS.filter((k) => k in obj),
      ...Object.keys(obj).filter((k) => !GENERAL_PRIORITY_KEYS.includes(k)),
    ];

    for (const key of orderedKeys) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (SENSITIVE_KEY_RE.test(key)) continue;
      if (isMailTool && !MAIL_SAFE_KEYS.has(key)) continue;
      // Для создания/обновления вики и комментариев не логируем потенциально длинный/чувствительный текст целиком.
      if (key === 'content' || key === 'text' || key === 'description' || key === 'comment' || key === 'result') {
        const raw = obj[key];
        if (typeof raw === 'string') parts.push(`${key}=(${raw.length} chars)`);
        continue;
      }
      const val = obj[key];
      if (val === undefined) continue;
      const rendered = summarizeScalar(val);
      if (rendered !== null) parts.push(`${key}=${rendered}`);
      if (parts.length >= 8) break;
    }
  }

  let summary = parts.length > 0 ? parts.join(', ') : toolName;
  if (opts.status === 'dry_run') {
    summary = `[dry_run] ${summary}`;
  } else if (opts.status === 'error' && opts.error !== undefined) {
    const rawMsg =
      opts.error instanceof Error
        ? opts.error.message
        : typeof opts.error === 'string'
          ? opts.error
          : 'error';
    const cleanErr = scrubSensitiveText(rawMsg.replace(/\s+/g, ' ').trim()).slice(0, 240);
    summary = cleanErr ? `${summary} | error: ${cleanErr}` : `${summary} | error`;
  }

  const scrubbed = scrubSensitiveText(summary);
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, maxLen - 1)}…` : scrubbed;
}

function positiveIntOrNull(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

/** Извлечь id записи (records.id) из аргументов или результата инструмента, если применимо. */
export function extractActionRecordId(toolName: string, args: unknown, output?: unknown): number | null {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    const obj = args as Record<string, unknown>;
    const direct = positiveIntOrNull(obj.recordId) ?? positiveIntOrNull(obj.taskId);
    if (direct !== null) return direct;
    if (
      (toolName === 'get_record' || toolName === 'update_record' || toolName === 'add_comment')
      && 'id' in obj
    ) {
      const fromId = positiveIntOrNull(obj.id);
      if (fromId !== null) return fromId;
    }
    if (Array.isArray(obj.recordIds) && obj.recordIds.length === 1) {
      const only = positiveIntOrNull(obj.recordIds[0]);
      if (only !== null) return only;
    }
  }
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const out = output as Record<string, unknown>;
    const fromOut = positiveIntOrNull(out.recordId);
    if (fromOut !== null) return fromOut;
    if (
      (toolName === 'create_record' || toolName === 'get_record' || toolName === 'update_record' || toolName === 'set_status')
      && 'id' in out
    ) {
      const createdId = positiveIntOrNull(out.id);
      if (createdId !== null) return createdId;
    }
  }
  return null;
}

/** Извлечь опциональный agentRunId из HTTP-заголовка X-Agent-Run-Id. */
export function parseAgentRunHeader(headerValue: string | undefined | null): number | null {
  if (!headerValue) return null;
  return positiveIntOrNull(headerValue);
}

export interface RecordMcpActionInput {
  accountId: number;
  userId: number;
  apiKeyId: number | null;
  agentRunId: number | null;
  toolName: string;
  recordId: number | null;
  status: McpActionStatus;
  summary: string;
  durationMs: number;
  source?: string | null;
  aiAgentId?: number | null;
  provider?: string | null;
  model?: string | null;
  proposalId?: number | null;
  decision?: string | null;
}

/**
 * Best-effort запись вызова MCP-инструмента в mcp_action_log.
 * Никогда не бросает исключение, чтобы сбой журнала не ломал выполнение инструмента.
 */
export async function recordMcpAction(input: RecordMcpActionInput, db: Db = pool): Promise<void> {
  try {
    const safeSummary = scrubSensitiveText(input.summary).slice(0, 2000);
    const safeToolName = scrubSensitiveText(input.toolName).slice(0, 120) || 'unknown';
    const safeDuration = Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.trunc(input.durationMs)
      : 0;
    await db.query(
      `INSERT INTO mcp_action_log
         (account_id, user_id, api_key_id, agent_run_id, tool_name, record_id, status, summary, duration_ms,
          source, ai_agent_id, provider, model, proposal_id, decision)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        input.accountId,
        input.userId,
        input.apiKeyId,
        input.agentRunId,
        safeToolName,
        input.recordId,
        input.status,
        safeSummary,
        safeDuration,
        input.source ?? null,
        input.aiAgentId ?? null,
        input.provider ? scrubSensitiveText(input.provider).slice(0, 80) : null,
        input.model ? scrubSensitiveText(input.model).slice(0, 160) : null,
        input.proposalId ?? null,
        input.decision ?? null,
      ],
    );
  } catch (err) {
    lg.warn({ err, toolName: input.toolName, accountId: input.accountId }, 'failed to record mcp action log');
  }
}

export interface McpActionLogFilters {
  beforeId?: number;
  apiKeyId?: number;
  userId?: number;
  agentRunId?: number;
  toolName?: string;
  status?: McpActionStatus;
  recordId?: number;
  from?: string;
  to?: string;
  limit?: number;
}

export interface McpActionLogEntry {
  id: number;
  accountId: number;
  userId: number;
  userName: string | null;
  userLogin: string | null;
  userKind: string | null;
  apiKeyId: number | null;
  apiKeyName: string | null;
  agentRunId: number | null;
  toolName: string;
  recordId: number | null;
  status: McpActionStatus;
  summary: string;
  durationMs: number;
  createdAt: string;
  source: string | null;
  aiAgentId: number | null;
  provider: string | null;
  model: string | null;
  proposalId: number | null;
  decision: string | null;
}

interface ActionLogRow {
  id: number | string;
  accountId: number | string;
  userId: number | string;
  userName: string | null;
  userLogin: string | null;
  userKind: string | null;
  apiKeyId: number | string | null;
  apiKeyName: string | null;
  agentRunId: number | string | null;
  toolName: string;
  recordId: number | string | null;
  status: McpActionStatus;
  summary: string;
  durationMs: number;
  createdAt: Date | string;
  source: string | null;
  aiAgentId: number | string | null;
  provider: string | null;
  model: string | null;
  proposalId: number | string | null;
  decision: string | null;
}

/**
 * Прочитать журнал действий MCP с соблюдением RBAC и RLS:
 *   • внешним учёткам — 403;
 *   • member — только свои вызовы, свои API-ключи и свои прогоны агентов; чужой userId → 403;
 *   • admin / owner — все вызовы аккаунта.
 */
export async function listMcpActionLog(
  filters: McpActionLogFilters,
  viewer: Viewer,
  acc: number,
  db: Db = pool,
): Promise<{ items: McpActionLogEntry[]; count: number; limit: number }> {
  if (viewer.isStaff === false) {
    throw FORBIDDEN('Журнал действий MCP доступен только сотрудникам');
  }

  const manager = isManagerRole(viewer.role);
  if (!manager && filters.userId !== undefined && filters.userId !== viewer.userId) {
    throw FORBIDDEN('Просматривать журнал действий других пользователей может только администратор или владелец');
  }

  const limit = Math.min(Math.max(1, Math.trunc(filters.limit ?? DEFAULT_LOG_LIMIT)), MAX_LOG_LIMIT);
  const params: unknown[] = [acc];
  const where: string[] = ['l.account_id = $1'];

  if (!manager) {
    const viewerParam = `$${params.push(viewer.userId)}`;
    where.push(
      `(l.user_id = ${viewerParam} OR k.user_id = ${viewerParam}`
      + ` OR EXISTS (SELECT 1 FROM dev_agent_runs ar WHERE ar.id = l.agent_run_id AND ar.account_id = $1`
      + ` AND (ar.initiator_id = ${viewerParam} OR ar.agent_user_id = ${viewerParam})))`,
    );
  }
  if (filters.userId !== undefined) {
    where.push(`l.user_id = $${params.push(filters.userId)}`);
  }
  if (filters.beforeId !== undefined) {
    where.push(`(l.created_at,l.id) < (SELECT anchor.created_at,anchor.id FROM mcp_action_log anchor
      WHERE anchor.account_id = $1 AND anchor.id = $${params.push(filters.beforeId)})`);
  }

  if (filters.apiKeyId !== undefined) {
    where.push(`l.api_key_id = $${params.push(filters.apiKeyId)}`);
  }
  if (filters.agentRunId !== undefined) {
    where.push(`l.agent_run_id = $${params.push(filters.agentRunId)}`);
  }
  if (filters.toolName !== undefined && filters.toolName.trim()) {
    where.push(`l.tool_name = $${params.push(filters.toolName.trim())}`);
  }
  if (filters.status !== undefined) {
    where.push(`l.status = $${params.push(filters.status)}`);
  }
  if (filters.recordId !== undefined) {
    where.push(`l.record_id = $${params.push(filters.recordId)}`);
  }
  if (filters.from !== undefined) {
    where.push(`l.created_at >= $${params.push(filters.from)}::timestamptz`);
  }
  if (filters.to !== undefined) {
    where.push(`l.created_at <= $${params.push(filters.to)}::timestamptz`);
  }

  const limitParam = `$${params.push(limit)}`;
  const { rows } = await db.query<ActionLogRow>(
    `SELECT l.id, l.account_id AS "accountId", l.user_id AS "userId",
            ${displayNameSql('u')} AS "userName", u.login AS "userLogin", u.kind AS "userKind",
            l.api_key_id AS "apiKeyId", k.name AS "apiKeyName",
            l.agent_run_id AS "agentRunId", l.tool_name AS "toolName",
            l.record_id AS "recordId", l.status, l.summary,
            l.duration_ms AS "durationMs", l.created_at AS "createdAt",
            l.source, l.ai_agent_id AS "aiAgentId", l.provider, l.model,
            l.proposal_id AS "proposalId", l.decision
       FROM mcp_action_log l
       LEFT JOIN users u ON u.id = l.user_id AND u.account_id = l.account_id
       LEFT JOIN api_keys k ON k.id = l.api_key_id AND k.account_id = l.account_id
      WHERE ${where.join(' AND ')}
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT ${limitParam}`,
    params,
  );

  const items: McpActionLogEntry[] = rows.map((r) => ({
    id: Number(r.id),
    accountId: Number(r.accountId),
    userId: Number(r.userId),
    userName: r.userName ?? null,
    userLogin: r.userLogin ?? null,
    userKind: r.userKind ?? null,
    apiKeyId: r.apiKeyId == null ? null : Number(r.apiKeyId),
    apiKeyName: r.apiKeyName ?? null,
    agentRunId: r.agentRunId == null ? null : Number(r.agentRunId),
    toolName: r.toolName,
    recordId: r.recordId == null ? null : Number(r.recordId),
    status: r.status,
    summary: r.summary,
    durationMs: Number(r.durationMs),
    createdAt: new Date(r.createdAt).toISOString(),
    source: r.source ?? null,
    aiAgentId: r.aiAgentId == null ? null : Number(r.aiAgentId),
    provider: r.provider ?? null,
    model: r.model ?? null,
    proposalId: r.proposalId == null ? null : Number(r.proposalId),
    decision: r.decision ?? null,
  }));

  return { items, count: items.length, limit };
}

export const actionLogTools: McpTool[] = [
  {
    name: 'list_mcp_action_log',
    description:
      'Журнал действий MCP-агентов: кто, каким API-ключом, в каком прогоне и какой инструмент вызвал, '
      + 'статус (ok/error/dry_run), длительность и безопасная сводка без секретов. '
      + 'Участник видит только свои ключи и прогоны, администратор и владелец — весь аккаунт.',
    inputSchema: {
      type: 'object',
      properties: {
        apiKeyId: { type: 'integer', minimum: 1, description: 'Фильтр по id API-ключа' },
        userId: { type: 'integer', minimum: 1, description: 'Фильтр по id пользователя (чужой — только admin/owner)' },
        agentRunId: { type: 'integer', minimum: 1, description: 'Фильтр по id прогона агента' },
        toolName: { type: 'string', maxLength: 120, description: 'Фильтр по точному имени инструмента' },
        status: { type: 'string', enum: [...MCP_ACTION_STATUSES], description: 'Фильтр по статусу: ok, error, dry_run' },
        recordId: { type: 'integer', minimum: 1, description: 'Фильтр по id затронутой записи' },
        from: { type: 'string', description: 'Начало периода (ISO-8601 или ГГГГ-ММ-ДД)' },
        to: { type: 'string', description: 'Конец периода (ISO-8601 или ГГГГ-ММ-ДД)' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_LOG_LIMIT,
          description: `Максимум строк (по умолчанию ${DEFAULT_LOG_LIMIT}, до ${MAX_LOG_LIMIT})`,
        },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args ?? {});
      const apiKeyId = optionalId(obj, 'apiKeyId');
      const userId = optionalId(obj, 'userId');
      const agentRunId = optionalId(obj, 'agentRunId');
      const toolName = optionalString(obj, 'toolName')?.trim();
      if (toolName !== undefined && toolName.length > 120) {
        throw new InvalidToolArgs('Поле "toolName" длиннее 120 символов');
      }
      const status = optionalEnum(obj, 'status', MCP_ACTION_STATUSES);
      const recordId = optionalId(obj, 'recordId');
      const from = optionalIsoDate(obj, 'from');
      const to = optionalIsoDate(obj, 'to');
      const limit = optionalLimit(obj, 'limit', DEFAULT_LOG_LIMIT, MAX_LOG_LIMIT);

      const acc = await accountId();
      return listMcpActionLog(
        { apiKeyId, userId, agentRunId, toolName, status, recordId, from, to, limit },
        viewer,
        acc,
      );
    },
  },
];
