// Почта для ИИ-агента по MCP-ключу: выборка писем по условиям, папки и полки
// со счётчиками, массовые действия с предпросмотром.
//
// Почта личная (model.ts): агент работает только с ящиком владельца ключа.
// Чужие ящики — только чтение через «Просмотр ящиков» (mailbox-mirrors.ts).
// Массовое изменение по умолчанию — предпросмотр: агент видит, что и сколько
// затронет, а меняет вторым вызовом с dry_run=false и в пределах лимита.

import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { ownMailboxId, resolveScope, type MailScope, type MailViewer } from './model.js';
import { scopeCond } from './mail-scope-sql.js';
import { CATEGORY_LABELS, type MailCategory } from './classify.js';
import { auditMailboxAccess } from './mailbox-audit.js';
import { escapeLike } from '../sql-like.js';
import { parseListUnsubscribe, type ListUnsubscribe } from './list-unsubscribe.js';

export const MAIL_CATEGORIES = ['social', 'newsletter', 'service', 'personal'] as const;
/** Папки, где лежат письма. «Помеченные» — виртуальная, по флажку. */
export const AGENT_FOLDERS = ['inbox', 'starred', 'outbox', 'sent', 'drafts', 'archive', 'spam', 'trash'] as const;
export type AgentFolder = (typeof AGENT_FOLDERS)[number];
/** Куда агент может переложить письмо. «Исходящие» — очередь отправки: туда нельзя. */
export const AGENT_MOVE_FOLDERS = ['inbox', 'archive', 'spam', 'trash'] as const;
export type AgentMoveFolder = (typeof AGENT_MOVE_FOLDERS)[number];
export const AGENT_ACTIONS = ['read', 'unread', 'move', 'archive', 'spam', 'not_spam', 'trash'] as const;
export type AgentAction = (typeof AGENT_ACTIONS)[number];

/** Предел одного массового изменения: по умолчанию и максимум. */
export const DEFAULT_MAX_AFFECTED = 100;
export const MAX_AFFECTED = 1000;
export const SAMPLE_SIZE = 20;
const MAX_LIST = 100;
const BODY_MAX = 20_000;
const AUDIT_IDS = 50;

/** Условия отбора писем. Пустые поля не сужают выборку. */
export interface MessageCriteria {
  /** id подключённого ящика (email_imap_accounts); undefined — все ящики. */
  mailboxId?: number;
  folder?: AgentFolder;
  category?: MailCategory;
  labelId?: number;
  /** Подстрока адреса или имени отправителя. */
  from?: string;
  /** Домен отправителя, с поддоменами. */
  fromDomain?: string;
  subject?: string;
  /** Слова в теме, тексте или отправителе. */
  q?: string;
  since?: string;
  until?: string;
  unread?: boolean;
  ids?: number[];
}

export interface AgentMessageItem {
  id: number;
  folder: string;
  category: string | null;
  fromName: string | null;
  fromEmail: string;
  subject: string;
  date: string;
  unread: boolean;
  starred: boolean;
  labelIds: number[];
  mailboxEmail: string | null;
  preview: string;
}

const notFound = (message: string): Error => Object.assign(new Error(message), { status: 404 });
const badRequest = (message: string): Error => Object.assign(new Error(message), { status: 400 });

/** Ящик ключа: чужой или выдуманный id — 404, а не тихое «все ящики». */
async function scopeOf(viewer: MailViewer, mailboxId: number | undefined): Promise<MailScope> {
  if (mailboxId === undefined) return { kind: 'all' };
  const scope = await resolveScope(viewer, mailboxId);
  if (scope.kind === 'all') throw notFound('Почтовый ящик не найден');
  return scope;
}

/** WHERE по условиям над письмом `m` своего ящика. params[0] — id внутреннего ящика. */
async function criteriaWhere(viewer: MailViewer, c: MessageCriteria, params: unknown[]): Promise<string> {
  params.push(await ownMailboxId(viewer));
  const conds = [`m.mailbox_id = $${params.length}`];
  const box = scopeCond(params, await scopeOf(viewer, c.mailboxId));
  if (box) conds.push(box);
  if (c.folder === 'starred') conds.push("m.is_starred AND m.folder NOT IN ('trash', 'spam')");
  else if (c.folder) { params.push(c.folder); conds.push(`m.folder = $${params.length}`); }
  if (c.category) { params.push(c.category); conds.push(`m.category = $${params.length}`); }
  if (c.labelId !== undefined) {
    params.push(c.labelId);
    conds.push(`EXISTS (SELECT 1 FROM email_message_labels l WHERE l.message_id = m.id AND l.label_id = $${params.length})`);
  }
  const like = (v: string): string => { params.push(`%${escapeLike(v.trim())}%`); return `$${params.length}`; };
  if (c.from?.trim()) { const p = like(c.from); conds.push(`(m.from_email ILIKE ${p} OR m.from_name ILIKE ${p})`); }
  if (c.fromDomain?.trim()) {
    params.push(c.fromDomain.trim().toLowerCase().replace(/^@/, ''));
    const p = `$${params.length}`;
    conds.push(`(lower(split_part(btrim(m.from_email), '@', 2)) = ${p}
      OR right(lower(split_part(btrim(m.from_email), '@', 2)), length(${p}) + 1) = '.' || ${p})`);
  }
  if (c.subject?.trim()) conds.push(`m.subject ILIKE ${like(c.subject)}`);
  for (const word of (c.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
    const p = like(word);
    conds.push(`(m.subject ILIKE ${p} OR m.body_text ILIKE ${p} OR m.from_email ILIKE ${p} OR m.from_name ILIKE ${p})`);
  }
  if (c.since) { params.push(c.since); conds.push(`COALESCE(m.sent_at, m.created_at) >= $${params.length}::timestamptz`); }
  if (c.until) { params.push(c.until); conds.push(`COALESCE(m.sent_at, m.created_at) < $${params.length}::timestamptz`); }
  if (c.unread !== undefined) conds.push(c.unread ? 'NOT m.is_read' : 'm.is_read');
  if (c.ids) { params.push(c.ids); conds.push(`m.id = ANY($${params.length}::bigint[])`); }
  return conds.join(' AND ');
}

const ITEM_SELECT = `SELECT m.id, m.folder, m.category, m.from_name AS "fromName", m.from_email AS "fromEmail",
    m.subject, COALESCE(m.sent_at, m.created_at) AS date, NOT m.is_read AS unread, m.is_starred AS starred,
    COALESCE((SELECT array_agg(l.label_id ORDER BY l.label_id) FROM email_message_labels l WHERE l.message_id = m.id),
             '{}'::bigint[]) AS "labelIds",
    ia.imap_user AS "mailboxEmail", left(regexp_replace(COALESCE(m.body_text, ''), '\\s+', ' ', 'g'), 200) AS preview
  FROM email_messages m LEFT JOIN email_imap_accounts ia ON ia.id = m.imap_account_id`;

type ItemRow = Omit<AgentMessageItem, 'id' | 'date' | 'labelIds'> & { id: string | number; date: Date | string; labelIds: unknown[] };

function toItem(r: ItemRow): AgentMessageItem {
  return {
    ...r, id: Number(r.id), date: new Date(r.date).toISOString(),
    labelIds: (r.labelIds ?? []).map(Number),
  };
}

/** Страница писем по условиям, новые первыми, и общее число подходящих. */
export async function listAgentMessages(
  viewer: MailViewer, c: MessageCriteria, page: { limit: number; offset: number },
): Promise<{ total: number; data: AgentMessageItem[]; nextOffset: number | null }> {
  const params: unknown[] = [];
  const where = await criteriaWhere(viewer, { folder: 'inbox', ...c }, params);
  const total = Number((await pool.query(`SELECT count(*)::int AS n FROM email_messages m WHERE ${where}`, params)).rows[0]?.n ?? 0);
  const limit = Math.min(Math.max(1, page.limit), MAX_LIST);
  params.push(limit, Math.max(0, page.offset));
  const rows = (await pool.query(
    `${ITEM_SELECT} WHERE ${where}
      ORDER BY COALESCE(m.sent_at, m.created_at) DESC, m.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`, params,
  )).rows as ItemRow[];
  const next = page.offset + rows.length;
  return { total, data: rows.map(toItem), nextOffset: next < total ? next : null };
}

/** Полки «Входящих» (встроенные и личные) со счётчиками по выбранному ящику. */
export async function agentShelves(viewer: MailViewer, mailboxId: number | undefined): Promise<{
  categories: { key: MailCategory; name: string; total: number; unread: number }[];
  labels: { id: number; name: string; total: number; unread: number }[];
}> {
  const params: unknown[] = [];
  const where = await criteriaWhere(viewer, { mailboxId, folder: 'inbox' }, params);
  const cats = (await pool.query(
    `SELECT m.category AS key, count(*)::int AS total, count(*) FILTER (WHERE NOT m.is_read)::int AS unread
       FROM email_messages m WHERE ${where} AND m.category IS NOT NULL GROUP BY 1`, params,
  )).rows as { key: MailCategory; total: number; unread: number }[];
  const byKey = new Map(cats.map((r) => [r.key, r]));
  const acc = await accountId();
  const labelParams: unknown[] = [];
  const labelWhere = await criteriaWhere(viewer, { mailboxId }, labelParams);
  labelParams.push(acc, viewer.userId);
  const labels = (await pool.query(
    `SELECT e.id, e.name,
            count(m.id)::int AS total, count(m.id) FILTER (WHERE NOT m.is_read)::int AS unread
       FROM email_labels e
       LEFT JOIN email_message_labels l ON l.label_id = e.id
       LEFT JOIN email_messages m ON m.id = l.message_id AND ${labelWhere}
      WHERE e.account_id = $${labelParams.length - 1} AND e.user_id = $${labelParams.length}
      GROUP BY e.id, e.name ORDER BY e.name, e.id`, labelParams,
  )).rows as { id: number | string; name: string; total: number; unread: number }[];
  return {
    categories: MAIL_CATEGORIES.map((key) => ({
      key, name: CATEGORY_LABELS[key], total: byKey.get(key)?.total ?? 0, unread: byKey.get(key)?.unread ?? 0,
    })),
    labels: labels.map((l) => ({ ...l, id: Number(l.id) })),
  };
}

export interface AgentMessageExtras {
  category: string | null;
  listId: string | null;
  /** Способы отписки из List-Unsubscribe; null — заголовка не было. От List-Id не зависит. */
  listUnsubscribe: ListUnsubscribe | null;
}

/** Полка, List-Id и способы отписки — то, чего нет в getMessage. */
export async function agentMessageExtras(viewer: MailViewer, id: number): Promise<AgentMessageExtras | null> {
  const params: unknown[] = [];
  const where = await criteriaWhere(viewer, { ids: [id] }, params);
  const row = (await pool.query(
    `SELECT m.category, m.list_id AS "listId", m.list_unsubscribe AS "listUnsubscribe",
            m.list_unsubscribe_post AS "listUnsubscribePost"
       FROM email_messages m WHERE ${where}`, params)).rows[0] as
    { category: string | null; listId: string | null; listUnsubscribe: string | null; listUnsubscribePost: string | null } | undefined;
  if (!row) return null;
  return {
    category: row.category ?? null,
    listId: row.listId ?? null,
    listUnsubscribe: parseListUnsubscribe(row.listUnsubscribe, row.listUnsubscribePost),
  };
}

/** Текст письма для модели: длинный обрезаем, но говорим об этом. */
export function clipBody(text: string): { bodyText: string; bodyTruncated: boolean } {
  return text.length > BODY_MAX
    ? { bodyText: text.slice(0, BODY_MAX), bodyTruncated: true }
    : { bodyText: text, bodyTruncated: false };
}

// ─── Массовые действия ───────────────────────────────────────────────────────

export interface AgentUpdate {
  action: AgentAction;
  /** Для move: папка и/или полка. */
  folder?: AgentMoveFolder;
  category?: MailCategory;
  labelId?: number;
}

export interface AgentUpdateResult {
  dryRun: boolean;
  matched: number;
  changed: number;
  maxAffected: number;
  overLimit: boolean;
  sample: AgentMessageItem[];
}

/** Есть ли в условиях хоть что-то, кроме выбора ящика: «всё подряд» случайно не меняем. */
export function hasNarrowing(c: MessageCriteria): boolean {
  return c.ids !== undefined || c.folder !== undefined || c.category !== undefined || c.labelId !== undefined
    || !!c.from?.trim() || !!c.fromDomain?.trim() || !!c.subject?.trim() || !!c.q?.trim()
    || c.since !== undefined || c.until !== undefined || c.unread !== undefined;
}

/** SET и дополнительное условие действия. Письма в «Исходящих» не трогаем: их отправляет воркер. */
function actionSql(u: AgentUpdate, params: unknown[]): { set: string | null; extra: string } {
  switch (u.action) {
    case 'read': return { set: 'is_read = TRUE', extra: 'NOT m.is_read' };
    case 'unread': return { set: 'is_read = FALSE', extra: 'm.is_read' };
    case 'archive': return { set: "folder = 'archive'", extra: "m.folder <> 'archive'" };
    case 'spam': return { set: "folder = 'spam'", extra: "m.folder <> 'spam'" };
    case 'not_spam': return { set: "folder = 'inbox'", extra: "m.folder = 'spam'" };
    // Только в корзину: окончательно агент не удаляет ничего.
    case 'trash': return { set: "folder = 'trash'", extra: "m.folder <> 'trash'" };
    case 'move': {
      const sets: string[] = [];
      if (u.folder) { params.push(u.folder); sets.push(`folder = $${params.length}`); }
      if (u.category) { params.push(u.category); sets.push(`category = $${params.length}, category_manual = TRUE`); }
      if (!sets.length && u.labelId === undefined) throw badRequest('Для move укажите folder, category или labelId');
      return { set: sets.length ? sets.join(', ') : null, extra: 'TRUE' };
    }
    default: throw badRequest('Неизвестное действие');
  }
}

async function assertOwnLabel(viewer: MailViewer, labelId: number): Promise<void> {
  const found = await pool.query('SELECT 1 FROM email_labels WHERE id=$1 AND account_id=$2 AND user_id=$3',
    [labelId, await accountId(), viewer.userId]);
  if (!found.rowCount) throw notFound('Личная полка не найдена');
}

/**
 * Массовое действие над письмами своего ящика. dryRun — только подсчёт и
 * образец. Больше maxAffected — отказ: агент сужает условия или поднимает
 * предел явно (не больше MAX_AFFECTED). Изменение и запись журнала — одной
 * транзакцией: без журнала изменение не проходит.
 */
export async function agentUpdateMessages(
  viewer: MailViewer, c: MessageCriteria, u: AgentUpdate, opts: { dryRun: boolean; maxAffected: number },
): Promise<AgentUpdateResult> {
  if (!hasNarrowing(c)) throw badRequest('Укажите ids или условия отбора писем (папку, отправителя, тему…)');
  if (u.labelId !== undefined) await assertOwnLabel(viewer, u.labelId);
  const maxAffected = Math.min(Math.max(1, opts.maxAffected), MAX_AFFECTED);
  const params: unknown[] = [];
  const where = await criteriaWhere(viewer, c, params);
  // Параметры SET — в отдельной копии: в подсчёте они не участвуют, а
  // неиспользованный $-параметр Postgres не принимает.
  const setParams = [...params];
  const { set, extra } = actionSql(u, setParams);
  const scoped = `${where} AND m.folder <> 'outbox' AND ${extra}`;

  const matched = Number((await pool.query(`SELECT count(*)::int AS n FROM email_messages m WHERE ${scoped}`, params)).rows[0]?.n ?? 0);
  const overLimit = matched > maxAffected;
  if (opts.dryRun) {
    const sample = (await pool.query(
      `${ITEM_SELECT} WHERE ${scoped} ORDER BY COALESCE(m.sent_at, m.created_at) DESC, m.id DESC LIMIT ${SAMPLE_SIZE}`, params,
    )).rows as ItemRow[];
    return { dryRun: true, matched, changed: 0, maxAffected, overLimit, sample: sample.map(toItem) };
  }
  if (overLimit) {
    throw badRequest(`Под условия подходит писем: ${matched} — больше предела ${maxAffected}. `
      + `Сузьте условия или передайте max_affected (не больше ${MAX_AFFECTED}).`);
  }
  const changed = await tx(async (db) => {
    const ids = (await db.query(
      `SELECT m.id FROM email_messages m WHERE ${scoped} ORDER BY m.id LIMIT ${maxAffected + 1} FOR UPDATE`, params,
    )).rows.map((r) => Number(r.id));
    if (ids.length > maxAffected) throw badRequest('Пока шёл разбор, писем стало больше предела — повторите предпросмотр');
    if (ids.length === 0) return [] as number[];
    // Условия повторяем и в UPDATE: письмо, ушедшее из выборки между
    // отбором и изменением, не трогаем.
    if (set) {
      await db.query(`UPDATE email_messages m SET ${set} WHERE ${scoped} AND m.id = ANY($${setParams.length + 1}::bigint[])`,
        [...setParams, ids]);
    }
    if (u.labelId !== undefined) {
      await db.query(
        `INSERT INTO email_message_labels (message_id, label_id) SELECT unnest($1::bigint[]), $2
         ON CONFLICT (message_id, label_id) DO NOTHING`, [ids, u.labelId]);
    }
    await auditMailboxAccess(viewer.userId, 'mail_agent_update', {
      via: 'mcp', action: u.action, count: ids.length, messageIds: ids.slice(0, AUDIT_IDS),
      ...(u.folder ? { folder: u.folder } : {}), ...(u.category ? { category: u.category } : {}),
      ...(u.labelId !== undefined ? { labelId: u.labelId } : {}),
    }, {}, db);
    return ids;
  });
  return { dryRun: false, matched, changed: changed.length, maxAffected, overLimit: false, sample: [] };
}
