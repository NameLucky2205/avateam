import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { t } from '@avateam/shared';

/**
 * Расход токенов агентами по записи.
 *
 * Отвечает на два вопроса карточки: «какой агент это делал» и «во что обошлось».
 * Заходов по одной задаче бывает несколько — у каждого свой агент и своя модель,
 * поэтому храним заходами, а в карточку отдаём и сумму, и разбивку.
 *
 * BIGINT приходит из pg числом (см. db.ts), но SUM возвращает numeric строкой —
 * поэтому агрегаты оборачиваем в Number() явно.
 */

export interface AgentUsageEntry {
  id: number;
  agentId: number;
  agentName: string;
  agentLogin: string;
  tokensIn: number;
  tokensOut: number;
  /** Чтение кэша: считается отдельно — оно дешевле и говорит о размере контекста. */
  tokensCached: number;
  model: string;
  note: string;
  createdAt: string;
}

export interface AgentUsageByAgent {
  agentId: number;
  name: string;
  login: string;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
}

export interface AgentUsageSummary {
  entries: AgentUsageEntry[];
  totalIn: number;
  totalOut: number;
  totalCached: number;
  byAgent: AgentUsageByAgent[];
}

/**
 * Потолок на один заход. Не бюджет, а защита от опечатки: пятьдесят миллионов
 * токенов за раз — это не работа по задаче, а лишний ноль в отчёте агента.
 */
export const MAX_TOKENS_PER_ENTRY = 50_000_000;

/**
 * У кэша потолок свой и намного выше. Кэш не «прочитан один раз»: модель
 * перечитывает весь накопленный разговор при каждом запросе, и за полтора часа
 * работы над задачей набегают сотни миллионов — при выходе в полсотни тысяч.
 * Общий потолок отбрасывал бы честно измеренный расход как опечатку.
 */
export const MAX_CACHED_PER_ENTRY = 5_000_000_000;

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

/** Неотрицательное целое в пределах потолка; иначе 400. */
export function validateTokens(value: unknown, field: string, max = MAX_TOKENS_PER_ENTRY): number {
  if (value == null) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw badRequest(t('{v0}: целое число от 0 до {v1}', { v0: field, v1: max }));
  }
  return value;
}

const MAX_MODEL_CHARS = 120;
const MAX_NOTE_CHARS = 500;

function trimmed(value: unknown, max: number, field: string): string {
  if (value == null) return '';
  if (typeof value !== 'string') throw badRequest(t('{v0}: строка', { v0: field }));
  const s = value.trim();
  if (s.length > max) throw badRequest(t('{v0}: не длиннее {v1} символов', { v0: field, v1: max }));
  return s;
}

export interface LogTokensInput {
  recordId: number;
  agentId: number;
  tokensIn?: unknown;
  tokensOut?: unknown;
  tokensCached?: unknown;
  model?: unknown;
  note?: unknown;
}

/** Записать заход агента. Пустой расход отвергается: такой строке нечего сказать. */
export async function logTokens(input: LogTokensInput): Promise<AgentUsageEntry> {
  const tokensIn = validateTokens(input.tokensIn, 'tokensIn');
  const tokensOut = validateTokens(input.tokensOut, 'tokensOut');
  const tokensCached = validateTokens(input.tokensCached, 'tokensCached', MAX_CACHED_PER_ENTRY);
  if (tokensIn + tokensOut + tokensCached === 0) {
    throw badRequest('Расход не указан: нужен tokensIn, tokensOut или tokensCached');
  }

  const model = trimmed(input.model, MAX_MODEL_CHARS, 'model');
  const note = trimmed(input.note, MAX_NOTE_CHARS, 'note');
  const acc = await accountId();

  /*
   * agentId приходит снаружи (человек отмечает чужой расход): без проверки
   * аккаунта расход можно было записать от имени пользователя чужого тенанта,
   * и он попадал бы в отчёт этой записи.
   */
  const who = (await pool.query(
    `SELECT COALESCE(NULLIF(TRIM(name || ' ' || COALESCE(surname, '')), ''), login) AS name, login
       FROM users WHERE id = $1 AND account_id = $2`,
    [input.agentId, acc]
  )).rows[0];
  if (!who) throw badRequest('Агент не найден');

  const { rows } = await pool.query(
    `INSERT INTO record_agent_usage
       (account_id, record_id, agent_id, tokens_in, tokens_out, tokens_cached, model, note)
     SELECT $1, r.id, $3, $4, $5, $6, $7, $8 FROM records r WHERE r.id = $2 AND r.account_id = $1
     RETURNING id, agent_id, tokens_in, tokens_out, tokens_cached, model, note, created_at`,
    [acc, input.recordId, input.agentId, tokensIn, tokensOut, tokensCached, model, note]
  );
  const row = rows[0];
  if (!row) throw Object.assign(new Error('Запись не найдена'), { status: 404 });

  return {
    id: Number(row.id),
    agentId: Number(row.agent_id),
    agentName: String(who.name ?? ''),
    agentLogin: String(who.login ?? ''),
    tokensIn: Number(row.tokens_in),
    tokensOut: Number(row.tokens_out),
    tokensCached: Number(row.tokens_cached),
    model: String(row.model ?? ''),
    note: String(row.note ?? ''),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/** Сколько токенов ушло на запись: заходы, сумма и разбивка по агентам. */
export async function usageOf(recordId: number): Promise<AgentUsageSummary> {
  const acc = await accountId();
  const { rows } = await pool.query(
    `SELECT u.id, u.agent_id, u.tokens_in, u.tokens_out, u.tokens_cached, u.model, u.note, u.created_at,
            COALESCE(NULLIF(TRIM(a.name || ' ' || COALESCE(a.surname, '')), ''), a.login) AS agent_name,
            a.login AS agent_login
       FROM record_agent_usage u
       JOIN users a ON a.id = u.agent_id
      WHERE u.record_id = $1 AND u.account_id = $2
      ORDER BY u.created_at DESC, u.id DESC
      LIMIT 200`,
    [recordId, acc]
  );

  const entries: AgentUsageEntry[] = rows.map((r) => ({
    id: Number(r.id),
    agentId: Number(r.agent_id),
    agentName: String(r.agent_name ?? ''),
    agentLogin: String(r.agent_login ?? ''),
    tokensIn: Number(r.tokens_in),
    tokensOut: Number(r.tokens_out),
    tokensCached: Number(r.tokens_cached),
    model: String(r.model ?? ''),
    note: String(r.note ?? ''),
    createdAt: new Date(r.created_at).toISOString(),
  }));

  return {
    entries,
    totalIn: entries.reduce((s, e) => s + e.tokensIn, 0),
    totalOut: entries.reduce((s, e) => s + e.tokensOut, 0),
    totalCached: entries.reduce((s, e) => s + e.tokensCached, 0),
    byAgent: groupByAgent(entries),
  };
}

function groupByAgent(entries: readonly AgentUsageEntry[]): AgentUsageByAgent[] {
  const acc = new Map<number, AgentUsageByAgent>();
  for (const e of entries) {
    const cur = acc.get(e.agentId)
      ?? { agentId: e.agentId, name: e.agentName, login: e.agentLogin, tokensIn: 0, tokensOut: 0, tokensCached: 0 };
    acc.set(e.agentId, {
      ...cur,
      tokensIn: cur.tokensIn + e.tokensIn,
      tokensOut: cur.tokensOut + e.tokensOut,
      tokensCached: cur.tokensCached + e.tokensCached,
    });
  }
  const weight = (a: AgentUsageByAgent): number => a.tokensIn + a.tokensOut + a.tokensCached;
  return [...acc.values()].sort((a, b) => weight(b) - weight(a));
}
