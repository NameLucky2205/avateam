// Разговоры с ассистентом: хранение переписки и её выдача.
//
// История строго личная. Чужой разговор — это чужие вопросы (видно, чем человек
// занят и чего не знает), чужие выводы и ссылки на записи, которые собеседник
// видел по своим правам. Поэтому user_id стоит в условии КАЖДОГО запроса, а не
// проверяется отдельной строкой выше по стеку: забыть условие в одном месте
// легко, а цена — чужая переписка на экране.

import { randomUUID } from 'node:crypto';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import type { ProposedAction } from './agents.js';
import type { RecordReference } from './references.js';

/** Заголовок разговора: первый вопрос, подрезанный до читаемой длины. */
const TITLE_MAX = 80;
/** Сколько сообщений по умолчанию подмешиваем модели как память разговора. */
export const DEFAULT_CONTEXT_MESSAGES = 20;

export interface ChatListItem {
  id: number;
  title: string;
  updatedAt: string;
  /** Старые попытки, на которые шлюз не ответил, показываем явно. */
  hasReply?: boolean;
}

export interface ChatMessageRow {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  actions?: ProposedAction[];
  /** Записи, на которые ассистент сослался: ответ остаётся кликабельным и завтра. */
  references?: RecordReference[];
  /** Число уникальных ПДн (152-ФЗ), замаскированных перед вызовом LLM и восстановленных локально. */
  piiRedactedCount?: number;
  createdAt: string;
}

export interface ChatDetail extends ChatListItem {
  messages: ChatMessageRow[];
}

/** Разговоры человека, свежие сверху. */
export async function listChats(userId: number): Promise<ChatListItem[]> {
  const acc = await accountId();
  const { rows } = await pool.query(
    `SELECT c.id, c.title, c.updated_at AS "updatedAt",
            EXISTS (SELECT 1 FROM ai_chat_messages m
                     WHERE m.chat_id = c.id AND m.account_id = c.account_id
                       AND m.role = 'assistant') AS "hasReply"
       FROM ai_chats c WHERE c.account_id = $1 AND c.user_id = $2
      ORDER BY c.updated_at DESC, c.id DESC`,
    [acc, userId]
  );
  return rows as ChatListItem[];
}

/** Завести разговор. Заголовок — из первого вопроса. */
export async function createChat(userId: number, firstPrompt: string): Promise<ChatListItem> {
  const acc = await accountId();
  const { rows } = await pool.query(
    `INSERT INTO ai_chats (account_id, user_id, title) VALUES ($1, $2, $3)
     RETURNING id, title, updated_at AS "updatedAt"`,
    [acc, userId, titleFrom(firstPrompt)]
  );
  const row = rows[0] as ChatListItem | undefined;
  if (!row) throw new Error('Не удалось создать разговор');
  return row;
}

/** Разговор целиком; null — если его нет или он не этого человека. */
export async function getChat(id: number, userId: number): Promise<ChatDetail | null> {
  const acc = await accountId();
  const head = (await pool.query(
    `SELECT id, title, updated_at AS "updatedAt"
       FROM ai_chats WHERE id = $1 AND account_id = $2 AND user_id = $3`,
    [id, acc, userId]
  )).rows[0] as ChatListItem | undefined;
  if (!head) return null;

  const { rows } = await pool.query(
    `SELECT id, role, content, actions, refs, created_at AS "createdAt"
       FROM ai_chat_messages WHERE chat_id = $1 AND account_id = $2 ORDER BY id`,
    [id, acc]
  );
  return { ...head, messages: rows.map(toMessage) };
}

/** Проверить владельца до вызова дорогого ИИ-шлюза, не загружая всю переписку. */
export async function ownsChat(id: number, userId: number): Promise<boolean> {
  const acc = await accountId();
  const found = await pool.query(
    'SELECT 1 FROM ai_chats WHERE id = $1 AND account_id = $2 AND user_id = $3',
    [id, acc, userId]
  );
  return (found.rowCount ?? 0) > 0;
}

/** Последние сообщения разговора — память для модели. Чужому — пусто. */
export async function recentMessages(
  id: number,
  userId: number,
  limit = DEFAULT_CONTEXT_MESSAGES,
): Promise<ChatMessageRow[]> {
  const acc = await accountId();
  const { rows } = await pool.query(
    `SELECT m.id, m.role, m.content, m.actions, m.refs, m.created_at AS "createdAt"
       FROM ai_chat_messages m
       JOIN ai_chats c ON c.id = m.chat_id AND c.user_id = $3
      WHERE m.chat_id = $1 AND m.account_id = $2
      ORDER BY m.id DESC LIMIT $4`,
    [id, acc, userId, limit]
  );
  return rows.map(toMessage).reverse();
}

/** Записать вопрос человека. */
export async function appendUserMessage(chatId: number, userId: number, content: string): Promise<void> {
  await appendMessage(chatId, userId, 'user', content);
}

/** Записать ответ ассистента вместе с тем, что он предложил сделать. Возвращает id сообщения. */
export async function appendAssistantMessage(
  chatId: number,
  userId: number,
  content: string,
  actions?: ProposedAction[],
  references?: RecordReference[],
  piiRedactedCount?: number,
): Promise<number> {
  return appendMessage(chatId, userId, 'assistant', content, actions, references, piiRedactedCount);
}

/** Найти id сообщения ассистента в разговоре по порядковому индексу ответа (0-based). */
export async function assistantMessageIdByIndex(
  chatId: number,
  userId: number,
  exchangeIndex: number,
): Promise<number | undefined> {
  if (!Number.isSafeInteger(exchangeIndex) || exchangeIndex < 0) return undefined;
  const acc = await accountId();
  const { rows } = await pool.query<{ id: number | string }>(
    `SELECT m.id
       FROM ai_chat_messages m
       JOIN ai_chats c ON c.id = m.chat_id AND c.account_id = m.account_id
      WHERE m.chat_id = $1 AND m.account_id = $2 AND c.user_id = $3 AND m.role = 'assistant'
      ORDER BY m.id ASC
      OFFSET $4 LIMIT 1`,
    [chatId, acc, userId, exchangeIndex],
  );
  const raw = rows[0]?.id;
  return raw != null ? Number(raw) : undefined;
}

/** Проверить, было ли предложенное действие уже выполнено (внутри разговора владельца). */
export async function isActionExecuted(
  chatId: number,
  messageId: number,
  actionIndex: number,
  userId: number,
): Promise<boolean> {
  if (!Number.isSafeInteger(actionIndex) || actionIndex < 0) return false;
  const acc = await accountId();
  const { rows } = await pool.query<{ executed: boolean }>(
    `SELECT (m.actions -> $4::int ->> 'executed') = 'true' AS executed
       FROM ai_chat_messages m
       JOIN ai_chats c ON c.id = m.chat_id AND c.account_id = m.account_id
      WHERE m.id = $2
        AND m.chat_id = $1
        AND m.account_id = $3
        AND c.user_id = $5
        AND m.role = 'assistant'
        AND jsonb_typeof(m.actions) = 'array'
        AND jsonb_array_length(m.actions) > $4::int
        AND jsonb_typeof(m.actions -> $4::int) = 'object'`,
    [chatId, messageId, acc, actionIndex, userId],
  );
  return rows[0]?.executed === true;
}

export type ActionClaimStatus = 'claimed' | 'already_executed' | 'in_progress' | 'not_found';

export type ActionClaimResult =
  | { status: 'claimed'; claimId: string; action: ProposedAction }
  | { status: 'already_executed' }
  | { status: 'in_progress' }
  | { status: 'not_found' };

/**
 * Атомарно захватывает предложенное действие перед выполнением через POST /api/ai/act (#627).
 * PostgreSQL сериализует конкурирующие UPDATE по строке ai_chat_messages: только один
 * параллельный запрос переведёт элемент в executing=true с уникальным claimId и получит
 * { status: 'claimed', claimId, action }; остальные увидят обновлённую строку и получат
 * 'in_progress' или 'already_executed'.
 */
export async function claimActionExecution(
  chatId: number,
  messageId: number,
  actionIndex: number,
  userId: number,
): Promise<ActionClaimResult> {
  if (!Number.isSafeInteger(actionIndex) || actionIndex < 0) return { status: 'not_found' };
  const acc = await accountId();
  const claimId = randomUUID();
  // Зависшая блокировка старше 5 минут допускает повторную попытку после аварийного рестарта.
  const claimed = await pool.query<{ id: number | string; action: unknown }>(
    `UPDATE ai_chat_messages m
        SET actions = jsonb_set(
          m.actions,
          ARRAY[$4::int::text],
          (m.actions -> $4::int) || jsonb_build_object('executing', true, 'executingAt', extract(epoch from now()), 'claimId', $6::text),
          false
        )
       FROM ai_chats c
      WHERE m.id = $2
        AND m.chat_id = $1
        AND m.account_id = $3
        AND c.id = m.chat_id
        AND c.account_id = $3
        AND c.user_id = $5
        AND m.role = 'assistant'
        AND jsonb_typeof(m.actions) = 'array'
        AND jsonb_array_length(m.actions) > $4::int
        AND jsonb_typeof(m.actions -> $4::int) = 'object'
        AND COALESCE(m.actions -> $4::int ->> 'executed', 'false') <> 'true'
        AND NOT (
          COALESCE(m.actions -> $4::int ->> 'executing', 'false') = 'true'
          AND (m.actions -> $4::int ->> 'executingAt') ~ '^[0-9]+(\\.[0-9]+)?$'
          AND (m.actions -> $4::int ->> 'executingAt')::double precision > extract(epoch from now()) - 300
        )
      RETURNING m.id, (m.actions -> $4::int) - 'executing' - 'executingAt' - 'claimId' AS action`,
    [chatId, messageId, acc, actionIndex, userId, claimId],
  );
  if ((claimed.rowCount ?? 0) > 0 && claimed.rows[0]) {
    const rawAction = claimed.rows[0].action;
    const action = (rawAction && typeof rawAction === 'object' && !Array.isArray(rawAction)
      ? stripActionLockFields(rawAction as Record<string, unknown>)
      : {}) as unknown as ProposedAction;
    return { status: 'claimed', claimId, action };
  }

  const { rows } = await pool.query<{ executed: boolean; executing: boolean }>(
    `SELECT (m.actions -> $4::int ->> 'executed') = 'true' AS executed,
            (m.actions -> $4::int ->> 'executing') = 'true' AS executing
       FROM ai_chat_messages m
       JOIN ai_chats c ON c.id = m.chat_id AND c.account_id = m.account_id
      WHERE m.id = $2
        AND m.chat_id = $1
        AND m.account_id = $3
        AND c.user_id = $5
        AND m.role = 'assistant'
        AND jsonb_typeof(m.actions) = 'array'
        AND jsonb_array_length(m.actions) > $4::int
        AND jsonb_typeof(m.actions -> $4::int) = 'object'`,
    [chatId, messageId, acc, actionIndex, userId],
  );
  if (!rows[0]) return { status: 'not_found' };
  if (rows[0].executed) return { status: 'already_executed' };
  // Если между UPDATE и SELECT конкурирующий запрос успел снять блокировку (executing=false),
  // возвращаем 'in_progress' (409), а не ложный 'not_found' (404).
  return { status: 'in_progress' };
}

/** Снять отметку выполнения в процессе при ошибке инструмента (только если claimId совпадает). */
export async function releaseActionClaim(
  chatId: number,
  messageId: number,
  actionIndex: number,
  userId: number,
  claimId: string,
): Promise<boolean> {
  if (!Number.isSafeInteger(actionIndex) || actionIndex < 0 || !claimId) return false;
  const acc = await accountId();
  const r = await pool.query(
    `UPDATE ai_chat_messages m
        SET actions = jsonb_set(
          m.actions,
          ARRAY[$4::int::text],
          (m.actions -> $4::int) - 'executing' - 'executingAt' - 'claimId',
          false
        )
       FROM ai_chats c
      WHERE m.id = $2
        AND m.chat_id = $1
        AND m.account_id = $3
        AND c.id = m.chat_id
        AND c.account_id = $3
        AND c.user_id = $5
        AND m.role = 'assistant'
        AND jsonb_typeof(m.actions) = 'array'
        AND jsonb_array_length(m.actions) > $4::int
        AND jsonb_typeof(m.actions -> $4::int) = 'object'
        AND COALESCE(m.actions -> $4::int ->> 'executed', 'false') <> 'true'
        AND (m.actions -> $4::int ->> 'claimId') = $6`,
    [chatId, messageId, acc, actionIndex, userId, claimId],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * Пометить предложенное действие выполненным в JSONB-колонке `actions`.
 * Строго сужено по `account_id`, `user_id` владельца и `claimId` текущего захвата.
 */
export async function markActionExecuted(
  chatId: number,
  messageId: number,
  actionIndex: number,
  userId: number,
  claimId?: string,
): Promise<boolean> {
  if (!Number.isSafeInteger(actionIndex) || actionIndex < 0) return false;
  if (claimId !== undefined && !claimId) return false;
  const acc = await accountId();
  const hasClaim = claimId !== undefined;
  const r = await pool.query(
    `UPDATE ai_chat_messages m
        SET actions = jsonb_set(
          m.actions,
          ARRAY[$4::int::text],
          ((m.actions -> $4::int) - 'executing' - 'executingAt' - 'claimId') || '{"executed":true}'::jsonb,
          false
        )
       FROM ai_chats c
      WHERE m.id = $2
        AND m.chat_id = $1
        AND m.account_id = $3
        AND c.id = m.chat_id
        AND c.account_id = $3
        AND c.user_id = $5
        AND m.role = 'assistant'
        AND jsonb_typeof(m.actions) = 'array'
        AND jsonb_array_length(m.actions) > $4::int
        AND jsonb_typeof(m.actions -> $4::int) = 'object'${hasClaim ? "\n        AND (m.actions -> $4::int ->> 'claimId') = $6" : ''}`,
    hasClaim ? [chatId, messageId, acc, actionIndex, userId, claimId] : [chatId, messageId, acc, actionIndex, userId],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Переименовать разговор. Чужой — «не найден»: существование чужого не подтверждаем. */
export async function renameChat(id: number, userId: number, title: string): Promise<void> {
  const acc = await accountId();
  const r = await pool.query(
    'UPDATE ai_chats SET title = $4, updated_at = now() WHERE id = $1 AND account_id = $2 AND user_id = $3',
    [id, acc, userId, titleFrom(title)]
  );
  if (!r.rowCount) throw notFound();
}

/** Удалить разговор вместе с перепиской (сообщения уходят каскадом по FK). */
export async function deleteChat(id: number, userId: number): Promise<void> {
  const acc = await accountId();
  const r = await pool.query(
    'DELETE FROM ai_chats WHERE id = $1 AND account_id = $2 AND user_id = $3',
    [id, acc, userId]
  );
  if (!r.rowCount) throw notFound();
}

async function appendMessage(
  chatId: number,
  userId: number,
  role: 'user' | 'assistant',
  content: string,
  actions?: ProposedAction[],
  references?: RecordReference[],
  piiRedactedCount?: number,
): Promise<number> {
  const acc = await accountId();
  /*
   * Принадлежность проверяем тем же запросом, что и пишем: отдельная проверка
   * «сначала прочитали, потом вставили» оставляет щель между двумя запросами,
   * а INSERT … SELECT просто ничего не вставит, если разговор не этого человека.
   */
  const r = await pool.query<{ id: number | string }>(
    `INSERT INTO ai_chat_messages (account_id, chat_id, role, content, actions, refs)
     SELECT $1, c.id, $3, $4, $5::jsonb, $7::jsonb FROM ai_chats c
      WHERE c.id = $2 AND c.account_id = $1 AND c.user_id = $6
     RETURNING id`,
    [
      acc, chatId, role, content,
      actions ? JSON.stringify(actions) : null,
      userId,
      encodeRefsColumn(references, piiRedactedCount),
    ]
  );
  if (!r.rowCount || !r.rows[0]) throw notFound();
  await pool.query('UPDATE ai_chats SET updated_at = now() WHERE id = $1 AND account_id = $2', [chatId, acc]);
  return Number(r.rows[0].id);
}

/**
 * Кодирует ссылки и счётчик защищённых ПДн (152-ФЗ) в JSONB-колонке `refs`:
 * без ПДн хранится прежний массив `RecordReference[]` (или null), при наличии ПДн —
 * конверт `{ items, piiRedactedCount }`, без миграции схемы и без загрязнения элементов массива.
 */
function encodeRefsColumn(references?: RecordReference[], piiRedactedCount?: number): string | null {
  const cleanPii = typeof piiRedactedCount === 'number' && Number.isFinite(piiRedactedCount) && piiRedactedCount > 0
    ? Math.trunc(piiRedactedCount)
    : 0;
  const items = references && references.length > 0 ? references : [];
  if (cleanPii > 0) return JSON.stringify({ items, piiRedactedCount: cleanPii });
  return items.length > 0 ? JSON.stringify(items) : null;
}

function parseRefsColumn(raw: unknown): { references?: RecordReference[]; piiRedactedCount?: number } {
  if (Array.isArray(raw)) {
    const refs = raw as RecordReference[];
    return refs.length > 0 ? { references: refs } : {};
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as { items?: unknown; piiRedactedCount?: unknown };
    const refs = Array.isArray(obj.items) ? (obj.items as RecordReference[]) : [];
    const count = typeof obj.piiRedactedCount === 'number' && Number.isFinite(obj.piiRedactedCount) && obj.piiRedactedCount > 0
      ? Math.trunc(obj.piiRedactedCount)
      : undefined;
    return {
      ...(refs.length > 0 ? { references: refs } : {}),
      ...(count !== undefined ? { piiRedactedCount: count } : {}),
    };
  }
  return {};
}

function stripActionLockFields(raw: Record<string, unknown>): Record<string, unknown> {
  const { executing: _executing, executingAt: _executingAt, claimId: _claimId, ...rest } = raw;
  return rest;
}

function toMessage(row: Record<string, unknown>): ChatMessageRow {
  const actions = Array.isArray(row.actions)
    ? (row.actions as Array<Record<string, unknown>>).map(
        (item) => stripActionLockFields(item) as unknown as ProposedAction,
      )
    : null;
  const parsedRefs = parseRefsColumn(row.refs);
  return {
    id: Number(row.id),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: String(row.content ?? ''),
    ...(actions && actions.length > 0 ? { actions } : {}),
    ...(parsedRefs.references ? { references: parsedRefs.references } : {}),
    ...(parsedRefs.piiRedactedCount !== undefined ? { piiRedactedCount: parsedRefs.piiRedactedCount } : {}),
    createdAt: String(row.createdAt),
  };
}

function titleFrom(prompt: string): string {
  const clean = prompt.trim().replace(/\s+/g, ' ');
  if (clean.length === 0) return 'Разговор';
  return clean.length > TITLE_MAX ? `${clean.slice(0, TITLE_MAX - 1).trimEnd()}…` : clean;
}

function notFound(): Error {
  return Object.assign(new Error('Разговор не найден'), { status: 404 });
}
