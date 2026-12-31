// Единый авторизованный путь вызова MCP-инструмента для обычного POST /api/mcp,
// MCP Code Mode (execute → erp.call) и сохранённых навыков.
//
// Гарантирует соблюдение всех слоёв защиты в одном месте:
//   1. Активный ALS-контекст (runWithAccount / runWithPermissionRole / runWithActingRole);
//   2. Лицензионная редакция (edition.isMcpToolAllowed);
//   3. Политика API-ключа и организации (keyAllowsTool);
//   4. Защита от повторов (runWithIdempotency) и пробный прогон (dry_run);
//   5. Аудит каждого вызова и отказа в mcp_action_log (recordMcpAction).
import { t } from '@avateam/shared';
import { currentAccountId, runWithAccount } from '../db.js';
import { currentPermissionActor, runWithActorPermissions } from '../permission-context.js';
import { runWithActingRole } from '../auth/acting-role.js';
import { getEditionPlugin } from '../edition/loader.js';
import type { EditionPlugin } from '../edition/contract.js';
import type { Viewer } from '../records.js';
import { findTool } from './tools.js';
import { keyAllowsTool, READ_ONLY_KEY_TOOL_SET } from './key-policy.js';
import { RPC_METHOD_NOT_FOUND } from './errors.js';
import {
  extractIdempotencyKey,
  isEffectiveDryRun,
  runWithIdempotency,
  toolSupportsDryRun,
} from './idempotency.js';
import {
  extractActionRecordId,
  recordMcpAction,
  sanitizeActionSummary,
} from './action-log.js';

export interface InvokeMcpToolOptions {
  toolName: string;
  rawArgs: unknown;
  viewer: Viewer;
  acc: number;
  allowedTools: readonly string[] | null;
  apiKeyId: number | null;
  agentRunId: number | null;
  idempotencyHeader?: string | null;
  edition?: Pick<EditionPlugin, 'isMcpToolAllowed'>;
  audit?: {
    source?: string | null;
    aiAgentId?: number | null;
    provider?: string | null;
    model?: string | null;
    proposalId?: number | null;
    decision?: string | null;
  };
}

export interface InvokeMcpToolResult {
  output: unknown;
  replayed: boolean;
  effectiveDryRun: boolean;
  durationMs: number;
}

/**
 * Выполнить один MCP-инструмент через общий конвейер безопасности, идемпотентности и аудита.
 */
export async function invokeMcpTool(opts: InvokeMcpToolOptions): Promise<InvokeMcpToolResult> {
  const executeCore = async (): Promise<InvokeMcpToolResult> => {
    const startedAt = Date.now();
    const calledToolName = opts.toolName;
    const rawArgs = opts.rawArgs;
    const edition = opts.edition ?? getEditionPlugin();

    try {
      if (!edition.isMcpToolAllowed(calledToolName)) {
        throw Object.assign(
          new Error(t('Инструмент доступен в коммерческой редакции AVATEAM')),
          { status: 402, code: 'edition_capability_required' },
        );
      }
      if (!keyAllowsTool(opts.allowedTools, calledToolName)) {
        throw Object.assign(
          new Error(t('Инструмент не разрешён для этого ключа')),
          {
            status: 403,
            code: 'tool_not_allowed',
            hint: t('Проверьте инструмент "{tool}" в «Мои ИИ-агенты и MCP» и разрешения организации.', { tool: calledToolName }),
          },
        );
      }
      const tool = findTool(calledToolName);
      if (!tool) {
        throw Object.assign(new Error(t('Инструмент не найден: {tool}', { tool: calledToolName })), {
          rpcCode: RPC_METHOD_NOT_FOUND,
        });
      }

      const { key, cleanArgs } = extractIdempotencyKey(rawArgs, opts.idempotencyHeader);
      const effectiveDryRun = isEffectiveDryRun(tool.name, cleanArgs, toolSupportsDryRun(tool.inputSchema));
      const { output, replayed } = await runWithIdempotency({
        acc: opts.acc,
        userId: opts.viewer.userId,
        toolName: tool.name,
        accessScope: String(opts.apiKeyId) + ':' + opts.viewer.role,
        key,
        cleanArgs,
        isDryRun: effectiveDryRun,
        readOnly: READ_ONLY_KEY_TOOL_SET.has(tool.name),
        execute: () => tool.handler(cleanArgs, opts.viewer),
      });

      const durationMs = Date.now() - startedAt;
      const status = effectiveDryRun ? 'dry_run' : 'ok';
      await recordMcpAction({
        accountId: opts.acc,
        userId: opts.viewer.userId,
        apiKeyId: opts.apiKeyId,
        agentRunId: opts.agentRunId,
        toolName: tool.name,
        recordId: extractActionRecordId(tool.name, cleanArgs, output),
        status,
        summary: sanitizeActionSummary(tool.name, cleanArgs, { status }),
        durationMs,
        ...opts.audit,
      });

      return { output, replayed, effectiveDryRun, durationMs };
    } catch (callErr) {
      await recordMcpAction({
        accountId: opts.acc,
        userId: opts.viewer.userId,
        apiKeyId: opts.apiKeyId,
        agentRunId: opts.agentRunId,
        toolName: calledToolName,
        recordId: extractActionRecordId(calledToolName, rawArgs),
        status: 'error',
        summary: sanitizeActionSummary(calledToolName, rawArgs, { status: 'error', error: callErr }),
        durationMs: Date.now() - startedAt,
        ...opts.audit,
      });
      throw callErr;
    }
  };

  if (currentAccountId() === opts.acc && currentPermissionActor() === opts.viewer.userId) {
    return runWithActingRole(opts.viewer, executeCore);
  }
  return runWithAccount(opts.acc, () =>
    runWithActorPermissions(opts.viewer.userId, () =>
      runWithActingRole(opts.viewer, executeCore)));
}
