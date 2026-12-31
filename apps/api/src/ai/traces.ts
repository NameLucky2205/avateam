// Трассы ассистента (#790). Пишутся только если администратор включил ai.traces_enabled.

import { AsyncLocalStorage } from 'node:async_hooks';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { scrubSensitiveText } from '../mcp/action-log.js';
import { scrubSecretsJson } from './injection-guard.js';

export interface TraceCall {
  name: string;
  arguments: unknown;
  result?: unknown;
  error?: string;
  ms: number;
}

const store = new AsyncLocalStorage<TraceCall[]>();

export function runWithTrace<T>(calls: TraceCall[], fn: () => Promise<T>): Promise<T> {
  return store.run(calls, fn);
}

export function noteTraceCall(call: TraceCall): void {
  store.getStore()?.push(scrubSecretsJson(call));
}

export async function tracesEnabled(): Promise<boolean> {
  const acc = await accountId();
  const row = (await pool.query(
    'SELECT value FROM account_settings WHERE account_id = $1 AND key = $2',
    [acc, 'ai.traces_enabled'],
  )).rows[0];
  return row?.value === true || row?.value?.enabled === true;
}

export async function setTracesEnabled(enabled: boolean): Promise<void> {
  const acc = await accountId();
  await pool.query(
    `INSERT INTO account_settings (account_id, key, value, updated_at)
     VALUES ($1, 'ai.traces_enabled', $2::jsonb, now())
     ON CONFLICT (account_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [acc, JSON.stringify(enabled)],
  );
}

export async function saveTrace(input: {
  userId: number;
  chatId: number | null;
  messageId: number | null;
  prompt: string;
  history: unknown;
  tools: unknown;
  toolTrace: TraceCall[];
  answer: string;
  proposals: unknown;
  provider: string | null;
  model: string | null;
  latencyMs: number;
}): Promise<number | null> {
  if (!(await tracesEnabled())) return null;
  const acc = await accountId();
  const { rows } = await pool.query(
    `INSERT INTO ai_traces
      (account_id, user_id, chat_id, message_id, prompt, history, tools, tool_trace, answer, proposals, provider, model, latency_ms)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10::jsonb,$11,$12,$13)
     RETURNING id`,
    [
      acc, input.userId, input.chatId, input.messageId,
      scrubSensitiveText(input.prompt).slice(0, 8000),
      JSON.stringify(scrubSecretsJson(input.history ?? [])),
      JSON.stringify(input.tools ?? []),
      JSON.stringify(scrubSecretsJson(input.toolTrace ?? [])),
      scrubSensitiveText(input.answer).slice(0, 16000),
      JSON.stringify(scrubSecretsJson(input.proposals ?? [])),
      input.provider, input.model, Math.max(0, Math.trunc(input.latencyMs)),
    ],
  );
  return Number(rows[0].id);
}

export async function getOwnTrace(id: number, userId: number, admin: boolean): Promise<Record<string, unknown> | null> {
  const acc = await accountId();
  const { rows } = await pool.query(
    admin
      ? 'SELECT * FROM ai_traces WHERE id = $1 AND account_id = $2 AND expires_at > now()'
      : 'SELECT * FROM ai_traces WHERE id = $1 AND account_id = $2 AND user_id = $3 AND expires_at > now()',
    admin ? [id, acc] : [id, acc, userId],
  );
  return rows[0] ?? null;
}

export async function rateTrace(messageId: number, userId: number, rating: 'up' | 'down', reason: string | null): Promise<boolean> {
  const acc = await accountId();
  const r = await pool.query(
    `UPDATE ai_traces SET feedback_rating = $4, feedback_reason = $5
      WHERE account_id = $1 AND user_id = $2 AND message_id = $3`,
    [acc, userId, messageId, rating, reason],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function deleteOwnTraces(userId: number): Promise<number> {
  const acc = await accountId();
  const r = await pool.query('DELETE FROM ai_traces WHERE account_id = $1 AND user_id = $2', [acc, userId]);
  return r.rowCount ?? 0;
}

export async function purgeExpiredTraces(): Promise<number> {
  const r = await pool.query('DELETE FROM ai_traces WHERE expires_at <= now()');
  return r.rowCount ?? 0;
}
