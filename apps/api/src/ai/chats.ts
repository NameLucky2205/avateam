// Разговоры с ассистентом: хранение переписки и её выдача.
//
// История строго личная. Чужой разговор — это чужие вопросы (видно, чем человек
// занят и чего не знает), чужие выводы и ссылки на записи, которые собеседник
// видел по своим правам. Поэтому user_id стоит в условии КАЖДОГО запроса, а не
// проверяется отдельной строкой выше по стеку: забыть условие в одном месте
// легко, а цена — чужая переписка на экране.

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

/** Записать ответ ассистента вместе с тем, что он предложил сделать. */
export async function appendAssistantMessage(
  chatId: number,
  userId: number,
  content: string,
  actions?: ProposedAction[],
  references?: RecordReference[],
): Promise<void> {
  await appendMessage(chatId, userId, 'assistant', content, actions, references);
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
): Promise<void> {
  const acc = await accountId();
  /*
   * Принадлежность проверяем тем же запросом, что и пишем: отдельная проверка
   * «сначала прочитали, потом вставили» оставляет щель между двумя запросами,
   * а INSERT … SELECT просто ничего не вставит, если разговор не этого человека.
   */
  const r = await pool.query(
    `INSERT INTO ai_chat_messages (account_id, chat_id, role, content, actions, refs)
     SELECT $1, c.id, $3, $4, $5::jsonb, $7::jsonb FROM ai_chats c
      WHERE c.id = $2 AND c.account_id = $1 AND c.user_id = $6`,
    [
      acc, chatId, role, content,
      actions ? JSON.stringify(actions) : null,
      userId,
      references && references.length > 0 ? JSON.stringify(references) : null,
    ]
  );
  if (!r.rowCount) throw notFound();
  await pool.query('UPDATE ai_chats SET updated_at = now() WHERE id = $1 AND account_id = $2', [chatId, acc]);
}

function toMessage(row: Record<string, unknown>): ChatMessageRow {
  const actions = row.actions as ProposedAction[] | null;
  const references = row.refs as RecordReference[] | null;
  return {
    id: Number(row.id),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: String(row.content ?? ''),
    ...(actions && actions.length > 0 ? { actions } : {}),
    ...(references && references.length > 0 ? { references } : {}),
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
