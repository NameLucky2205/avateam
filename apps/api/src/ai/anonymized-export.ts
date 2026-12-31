// Обезличенная выгрузка трасс (#791). Только при opt-in администратора.
// Передача наружу этим кодом не выполняется.

import { createHmac, randomBytes, type BinaryLike } from 'node:crypto';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { createPiiSession } from './pii-redactor.js';
import { scrubSecrets } from './injection-guard.js';

// Записи про доступы и пароли исключаются целиком (проверяем только тексты диалога,
// а не имена колонок вроде prompt_tokens).
const ACCESS_TOPIC_RE = /(парол|password|доступ[ауеыо]?|учётн\w*\s+данн|учетн\w*\s+данн|private[_ -]?key|ssh[_ -]?key)/i;
const ADDRESS_RE = /(^|[\s,(])(?:г\.|город|ул\.|улица|пр\.|проспект|д\.)\s+[A-Za-zА-Яа-яЁё0-9.-]+(?:\s+[A-Za-zА-Яа-яЁё0-9.-]+){0,2}/gi;

export async function exportOptIn(): Promise<boolean> {
  const acc = await accountId();
  const row = (await pool.query(
    "SELECT value FROM account_settings WHERE account_id = $1 AND key = 'ai.export_opt_in'",
    [acc],
  )).rows[0];
  return row?.value === true;
}

export async function setExportOptIn(enabled: boolean): Promise<void> {
  const acc = await accountId();
  await pool.query(
    "INSERT INTO account_settings (account_id, key, value, updated_at) VALUES ($1, 'ai.export_opt_in', $2::jsonb, now()) ON CONFLICT (account_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
    [acc, JSON.stringify(enabled)],
  );
}

function pseudonym(kind: string, id: unknown, exportKey: BinaryLike): string {
  const hash = createHmac('sha256', exportKey).update(kind + ':' + String(id)).digest('hex').slice(0, 10);
  return kind + '_' + hash;
}

async function dictionaries(): Promise<string[]> {
  const acc = await accountId();
  const users = await pool.query('SELECT name, surname FROM users WHERE account_id = $1', [acc]);
  const orgs = await pool.query(
    "SELECT r.title FROM records r JOIN object_types t ON t.id = r.object_type_id WHERE r.account_id = $1 AND t.key IN ('counterparty', 'contact') AND r.deleted_at IS NULL",
    [acc],
  );
  const words: string[] = [];
  for (const u of users.rows) {
    for (const part of [u.name, u.surname, [u.name, u.surname].filter(Boolean).join(' ')]) {
      if (typeof part === 'string' && part.trim().length >= 3) words.push(part.trim());
    }
  }
  for (const o of orgs.rows) {
    if (typeof o.title === 'string' && o.title.trim().length >= 3) words.push(o.title.trim());
  }
  return [...new Set(words)].sort((a, b) => b.length - a.length);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
}

export function anonymizeText(
  text: string,
  dict: readonly string[],
  ids: Map<string, string>,
  exportKey: BinaryLike = randomBytes(32),
): string {
  const pii = createPiiSession();
  let out = scrubSecrets(pii.redactText(text));
  out = out.replace(ADDRESS_RE, '$1[ADDRESS]');
  for (const word of dict) {
    out = out.replace(new RegExp(escapeRe(word), 'gi'), '[NAME]');
  }
  out = out.replace(/#(\d{1,12})\b/g, (_m, id: string) => {
    if (!ids.has(id)) ids.set(id, pseudonym('rec', id, exportKey));
    return '#' + ids.get(id);
  });
  return out;
}

function anonymizeValue(
  value: unknown,
  dict: readonly string[],
  ids: Map<string, string>,
  exportKey: BinaryLike,
): unknown {
  if (typeof value === 'string') return anonymizeText(value, dict, ids, exportKey);
  if (Array.isArray(value)) return value.map((v) => anonymizeValue(v, dict, ids, exportKey));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/^(id|recordId|record_id|userId|user_id)$/.test(k) && (typeof v === 'number' || typeof v === 'string')) {
        const key = String(v);
        if (!ids.has(key)) ids.set(key, pseudonym('id', key, exportKey));
        out[k] = ids.get(key);
      } else {
        out[k] = anonymizeValue(v, dict, ids, exportKey);
      }
    }
    return out;
  }
  return value;
}

function traceContentText(row: Record<string, unknown>): string {
  return [
    String(row.prompt ?? ''),
    String(row.answer ?? ''),
    JSON.stringify(row.history ?? []),
    JSON.stringify(row.tool_trace ?? []),
    JSON.stringify(row.proposals ?? []),
  ].join('\n');
}

export async function buildAnonymizedExport(
  options?: { salt?: BinaryLike },
): Promise<{ enabled: boolean; jsonl: string; lines: number }> {
  if (!(await exportOptIn())) return { enabled: false, jsonl: '', lines: 0 };
  const exportKey = options?.salt ?? randomBytes(32);
  const acc = await accountId();
  const dict = await dictionaries();
  const traces = await pool.query(
    'SELECT * FROM ai_traces WHERE account_id = $1 AND expires_at > now() ORDER BY id',
    [acc],
  );
  const lines: string[] = [];
  for (const row of traces.rows as Array<Record<string, unknown>>) {
    if (ACCESS_TOPIC_RE.test(traceContentText(row))) continue;
    const ids = new Map<string, string>();
    const messages = [
      ...((row.history as Array<{ role?: string; content?: string }>) ?? []).map((m) => ({
        role: m.role ?? 'user',
        content: anonymizeText(String(m.content ?? ''), dict, ids, exportKey),
      })),
      { role: 'user', content: anonymizeText(String(row.prompt ?? ''), dict, ids, exportKey) },
      { role: 'assistant', content: anonymizeText(String(row.answer ?? ''), dict, ids, exportKey) },
    ];
    const item = {
      id: pseudonym('trace', row.id, exportKey),
      split: 'train',
      category: 'assistant',
      origin: 'erp',
      sources: [],
      messages,
      tools: anonymizeValue(row.tools ?? [], dict, ids, exportKey),
      provider: row.provider,
      model: row.model,
      tool_trace: anonymizeValue(row.tool_trace ?? [], dict, ids, exportKey),
      proposal: anonymizeValue(row.proposals ?? [], dict, ids, exportKey),
      feedback: row.feedback_rating
        ? { rating: row.feedback_rating, reason: anonymizeText(String(row.feedback_reason ?? ''), dict, ids, exportKey) }
        : null,
      latency_ms: row.latency_ms,
      usage: { prompt_tokens: row.prompt_tokens, completion_tokens: row.completion_tokens },
    };
    lines.push(JSON.stringify(item));
  }
  return { enabled: true, jsonl: lines.join('\n') + (lines.length ? '\n' : ''), lines: lines.length };
}
