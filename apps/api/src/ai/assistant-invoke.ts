// Единый исполнитель инструментов ассистента (#788).
// Читающие вызовы и подтверждённые изменения идут через invokeMcpTool,
// поэтому попадают в mcp_action_log с политикой доступа MCP.

import { accountId } from '../metamodel.js';
import { invokeMcpTool } from '../mcp/invoke-tool.js';
import { recordMcpAction, sanitizeActionSummary, extractActionRecordId } from '../mcp/action-log.js';
import { findTool } from '../mcp/tools.js';
import type { Viewer } from '../records.js';
import { normalizeToolArguments } from './tool-arguments.js';
import { findChatTool, runChatTool } from './chat-tools.js';
import { CHAT_ANALYSIS_TOOL_NAME } from './chat-code-tool.js';

export interface AssistantAudit {
  aiAgentId?: number | null;
  provider?: string | null;
  model?: string | null;
  proposalId?: number | null;
  decision?: 'proposed' | 'confirmed' | 'rejected' | 'failed' | null;
}

function auditFields(audit: AssistantAudit | undefined) {
  return {
    source: 'assistant',
    aiAgentId: audit?.aiAgentId ?? null,
    provider: audit?.provider ?? null,
    model: audit?.model ?? null,
    proposalId: audit?.proposalId ?? null,
    decision: audit?.decision ?? null,
  };
}

export async function invokeAssistantTool(
  name: string,
  args: Record<string, unknown>,
  viewer: Viewer,
  audit?: AssistantAudit,
): Promise<unknown> {
  const chatTool = findChatTool(name);
  const mcpTool = findTool(name);
  const schema = chatTool?.inputSchema ?? mcpTool?.inputSchema;
  const normalized = schema
    ? normalizeToolArguments(args, schema) as Record<string, unknown>
    : args;

  if (!mcpTool) {
    // run_analysis нет в реестре MCP: исполняем прежним обработчиком чата и пишем журнал сами.
    const started = Date.now();
    const acc = await accountId();
    try {
      const output = await runChatTool(name, args, viewer);
      await recordMcpAction({
        accountId: acc,
        userId: viewer.userId,
        apiKeyId: null,
        agentRunId: null,
        toolName: name,
        recordId: extractActionRecordId(name, normalized, output),
        status: 'ok',
        summary: sanitizeActionSummary(name, normalized, { status: 'ok' }),
        durationMs: Date.now() - started,
        ...auditFields(audit),
      });
      return output;
    } catch (err) {
      await recordMcpAction({
        accountId: acc,
        userId: viewer.userId,
        apiKeyId: null,
        agentRunId: null,
        toolName: name,
        recordId: extractActionRecordId(name, normalized),
        status: 'error',
        summary: sanitizeActionSummary(name, normalized, { status: 'error', error: err }),
        durationMs: Date.now() - started,
        ...auditFields(audit),
      });
      throw err;
    }
  }

  const acc = await accountId();
  const result = await invokeMcpTool({
    toolName: name,
    rawArgs: normalized,
    viewer,
    acc,
    allowedTools: null,
    apiKeyId: null,
    agentRunId: null,
    audit: auditFields(audit),
  });
  return result.output;
}

/** Запись решения по предложению без повторного выполнения инструмента. */
export async function logAssistantDecision(input: {
  viewer: Viewer;
  tool: string;
  args: Record<string, unknown>;
  audit: AssistantAudit;
  status?: 'ok' | 'error';
}): Promise<void> {
  const acc = await accountId();
  const status = input.status ?? 'ok';
  await recordMcpAction({
    accountId: acc,
    userId: input.viewer.userId,
    apiKeyId: null,
    agentRunId: null,
    toolName: input.tool,
    recordId: extractActionRecordId(input.tool, input.args),
    status,
    summary: sanitizeActionSummary(input.tool, input.args, { status }),
    durationMs: 0,
    ...auditFields(input.audit),
  });
}

export { CHAT_ANALYSIS_TOOL_NAME };
