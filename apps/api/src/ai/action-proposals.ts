// Предложения изменений ассистента (#787).
//
// Пишущий вызов модели сохраняется здесь вместе со снимком «было → станет».
// Подтверждение принимает только id: инструмент и аргументы берутся из базы,
// поэтому подмена в запросе ничего не меняет. Переход proposed -> confirmed
// выполняется одним UPDATE, поэтому два одновременных подтверждения дают одно
// выполнение (#627).

import { createHash } from 'node:crypto';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { getRecord } from '../records.js';
import type { Viewer } from '../records.js';

export const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;

export type ProposalStatus = 'proposed' | 'confirmed' | 'rejected' | 'expired' | 'failed';

export interface ActionProposal {
  id: number;
  userId: number;
  chatId: number | null;
  messageId: number | null;
  actionIndex: number | null;
  tool: string;
  args: Record<string, unknown>;
  preview: Record<string, unknown>;
  status: ProposalStatus;
  expiresAt: string;
  aiAgentId: number | null;
  provider: string | null;
  model: string | null;
}

export interface ProposalPreview {
  recordId?: number;
  recordTitle?: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return '{' + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
  }
  return JSON.stringify(value ?? null);
}

export function argsHash(tool: string, args: unknown): string {
  return createHash('sha256').update(tool + '\n' + canonical(args)).digest('hex');
}

function recordIdOf(tool: string, args: Record<string, unknown>): number | null {
  const raw = tool === 'create_record' ? null : (args.recordId ?? args.id);
  const id = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

/** Снимок «было → станет». Недоступная запись не раскрывается: before = null. */
export async function buildProposalPreview(
  tool: string,
  args: Record<string, unknown>,
  viewer: Viewer,
): Promise<ProposalPreview> {
  if (tool === 'create_record') {
    return { before: null, after: { ...args } };
  }
  const recordId = recordIdOf(tool, args);
  if (recordId == null) return { before: null, after: { ...args } };
  let record: Record<string, unknown> | null = null;
  try {
    record = await getRecord(recordId, viewer) as Record<string, unknown> | null;
  } catch {
    record = null;
  }
  const before = record
    ? pick(record, ['title', 'statusKey', 'statusName', 'dueAt', 'assigneeIds', 'assignees', 'data'])
    : null;
  const patch = args.patch && typeof args.patch === 'object' && !Array.isArray(args.patch)
    ? args.patch as Record<string, unknown>
    : {};
  let after: Record<string, unknown>;
  if (tool === 'update_record') after = { ...(before ?? {}), ...patch };
  else if (tool === 'set_status') after = { ...(before ?? {}), statusKey: args.statusKey };
  else if (tool === 'set_assignees') after = { ...(before ?? {}), assigneeIds: args.assigneeIds ?? args.userIds };
  else if (tool === 'add_comment') after = { ...(before ?? {}), comment: args.text };
  else if (tool === 'set_page') after = { ...(before ?? {}), description: args.content };
  else after = { ...(before ?? {}), ...args };
  return {
    recordId,
    ...(record && typeof record.title === 'string' ? { recordTitle: record.title } : {}),
    before,
    after,
  };
}

function rowToProposal(row: Record<string, unknown>): ActionProposal {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    chatId: row.chat_id == null ? null : Number(row.chat_id),
    messageId: row.message_id == null ? null : Number(row.message_id),
    actionIndex: row.action_index == null ? null : Number(row.action_index),
    tool: String(row.tool),
    args: (row.args ?? {}) as Record<string, unknown>,
    preview: (row.preview ?? {}) as Record<string, unknown>,
    status: row.status as ProposalStatus,
    expiresAt: new Date(row.expires_at as string).toISOString(),
    aiAgentId: row.ai_agent_id == null ? null : Number(row.ai_agent_id),
    provider: row.provider == null ? null : String(row.provider),
    model: row.model == null ? null : String(row.model),
  };
}

export async function createProposal(input: {
  userId: number;
  chatId: number | null;
  messageId: number | null;
  actionIndex: number;
  tool: string;
  args: Record<string, unknown>;
  preview: ProposalPreview;
  aiAgentId?: number | null;
  provider?: string | null;
  model?: string | null;
}): Promise<ActionProposal> {
  const acc = await accountId();
  const { rows } = await pool.query(
    `INSERT INTO ai_action_proposals
       (account_id, user_id, chat_id, message_id, action_index, tool, args, args_hash, preview, expires_at, ai_agent_id, provider, model)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, now() + ($10::bigint * interval '1 millisecond'), $11, $12, $13)
     RETURNING *`,
    [
      acc, input.userId, input.chatId, input.messageId, input.actionIndex,
      input.tool, JSON.stringify(input.args), argsHash(input.tool, input.args),
      JSON.stringify(input.preview), PROPOSAL_TTL_MS,
      input.aiAgentId ?? null, input.provider ?? null, input.model ?? null,
    ],
  );
  return rowToProposal(rows[0] as Record<string, unknown>);
}

/** Предложение владельца. Чужое — null, существование не раскрывается. */
export async function getOwnProposal(id: number, userId: number): Promise<ActionProposal | null> {
  const acc = await accountId();
  const { rows } = await pool.query(
    'SELECT * FROM ai_action_proposals WHERE id = $1 AND account_id = $2 AND user_id = $3',
    [id, acc, userId],
  );
  return rows[0] ? rowToProposal(rows[0] as Record<string, unknown>) : null;
}

export type ClaimResult =
  | { kind: 'claimed'; proposal: ActionProposal }
  | { kind: 'missing' }
  | { kind: 'expired' }
  | { kind: 'conflict'; status: ProposalStatus };

/** Атомарно занять предложение для выполнения или отклонения. */
export async function claimProposal(
  id: number,
  userId: number,
  next: 'confirmed' | 'rejected',
): Promise<ClaimResult> {
  const acc = await accountId();
  const claimed = await pool.query(
    `UPDATE ai_action_proposals
        SET status = $4, decided_at = now()
      WHERE id = $1 AND account_id = $2 AND user_id = $3
        AND status = 'proposed' AND expires_at > now()
      RETURNING *`,
    [id, acc, userId, next],
  );
  if (claimed.rows[0]) return { kind: 'claimed', proposal: rowToProposal(claimed.rows[0] as Record<string, unknown>) };

  const expired = await pool.query(
    `UPDATE ai_action_proposals
        SET status = 'expired', decided_at = now()
      WHERE id = $1 AND account_id = $2 AND user_id = $3
        AND status = 'proposed' AND expires_at <= now()
      RETURNING id`,
    [id, acc, userId],
  );
  if ((expired.rowCount ?? 0) > 0) return { kind: 'expired' };

  const current = await getOwnProposal(id, userId);
  if (!current) return { kind: 'missing' };
  if (current.status === 'expired') return { kind: 'expired' };
  return { kind: 'conflict', status: current.status };
}

export async function markProposalFailed(id: number, userId: number): Promise<void> {
  const acc = await accountId();
  await pool.query(
    `UPDATE ai_action_proposals SET status = 'failed'
      WHERE id = $1 AND account_id = $2 AND user_id = $3 AND status = 'confirmed'`,
    [id, acc, userId],
  );
}

/** Сохранить предложения для действий ответа и приписать им id и снимок. */
export async function attachProposals<T extends { tool: string; args: Record<string, unknown> }>(
  actions: T[],
  ctx: { userId: number; chatId: number | null; messageId: number | null; viewer: Viewer; aiAgentId?: number | null; provider?: string | null; model?: string | null },
): Promise<Array<T & { proposalId: number; preview: ProposalPreview; proposalStatus: ProposalStatus; expiresAt: string }>> {
  const out: Array<T & { proposalId: number; preview: ProposalPreview; proposalStatus: ProposalStatus; expiresAt: string }> = [];
  for (let i = 0; i < actions.length; i++) {
    const action = actions[i]!;
    const preview = await buildProposalPreview(action.tool, action.args ?? {}, ctx.viewer);
    const saved = await createProposal({
      userId: ctx.userId,
      chatId: ctx.chatId,
      messageId: ctx.messageId,
      actionIndex: i,
      tool: action.tool,
      args: action.args ?? {},
      preview,
      aiAgentId: ctx.aiAgentId ?? null,
      provider: ctx.provider ?? null,
      model: ctx.model ?? null,
    });
    out.push({ ...action, proposalId: saved.id, preview, proposalStatus: saved.status, expiresAt: saved.expiresAt });
  }
  return out;
}

export async function saveMessageActions(messageId: number, userId: number, actions: unknown): Promise<void> {
  const acc = await accountId();
  await pool.query(
    `UPDATE ai_chat_messages m SET actions = $4::jsonb
       FROM ai_chats c
      WHERE m.id = $1 AND m.chat_id = c.id AND c.account_id = $2 AND c.user_id = $3 AND m.account_id = $2`,
    [messageId, acc, userId, JSON.stringify(actions)],
  );
}
