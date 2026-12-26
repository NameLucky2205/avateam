/**
 * Вид «Люди» в почте (GitLab #176): собеседники и лента всей переписки с одним
 * человеком. Правила — people-rules.ts; здесь выборка из своего ящика.
 *
 * Собеседников собираем по окну последних писем, а не по всему ящику: «Люди» —
 * про текущую переписку, а группировка по всей истории означала бы полный
 * проход ящика на каждое открытие.
 */
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { getMessagesByIds, type MailMessageDetail, type MailViewer } from './model.js';
import { groupPeople, parsePersonKey, personKey, type PeopleRow, type Person } from './people-rules.js';

/** Сколько последних писем ящика просматриваем ради списка собеседников. */
export const PEOPLE_WINDOW = 3000;
/** Сколько писем отдаём в ленту одного собеседника. */
export const PERSON_FEED_MAX = 200;
const PREVIEW_MAX = 140;
/** Папки живой переписки: без черновиков, корзины, спама и неотправленного. */
const TALK_FOLDERS = `m.folder IN ('inbox','sent','archive')`;

const PEOPLE_COLUMNS = `m.id, m.direction, m.from_name AS "fromName", m.from_email AS "fromEmail",
  m.to_addrs->0->>'name' AS "toName", m.to_addrs->0->>'email' AS "toEmail",
  m.contact_id AS "contactId", c.title AS "contactName", m.category, NOT m.is_read AS unread,
  m.subject, left(m.body_text, ${PREVIEW_MAX}) AS preview, COALESCE(m.sent_at, m.created_at) AS date`;
const PEOPLE_FROM = `FROM email_messages m
  JOIN email_mailboxes box ON box.id=m.mailbox_id AND box.account_id=m.account_id
   -- Тот же ящик, из которого потом читается лента (model.ts mailboxFor): иначе
   -- собеседник нашёлся бы в одном ящике, а его письма не открылись бы в другом.
   AND box.id=(SELECT b.id FROM email_mailboxes b WHERE b.account_id=$1 AND b.user_id=$2 ORDER BY b.id LIMIT 1)
  LEFT JOIN records c ON c.id=m.contact_id AND c.account_id=m.account_id AND c.deleted_at IS NULL`;

function toRow(raw: Record<string, unknown>): PeopleRow {
  return {
    id: Number(raw.id), direction: raw.direction === 'out' ? 'out' : 'in',
    fromName: (raw.fromName as string | null) ?? null, fromEmail: String(raw.fromEmail ?? ''),
    toName: (raw.toName as string | null) ?? null, toEmail: (raw.toEmail as string | null) ?? null,
    // Удалённый контакт не считается привязкой: строка встанет по адресу.
    contactId: raw.contactName == null || raw.contactId == null ? null : Number(raw.contactId),
    contactName: (raw.contactName as string | null) ?? null, category: (raw.category as string | null) ?? null,
    unread: raw.unread === true, subject: String(raw.subject ?? ''),
    preview: String(raw.preview ?? '').replace(/\s+/g, ' ').trim(), date: new Date(raw.date as string).toISOString(),
  };
}

/** Собеседники по последним письмам своего ящика, новые сверху. */
export async function listPeople(viewer: MailViewer): Promise<Person[]> {
  const rows = (await pool.query(
    `SELECT ${PEOPLE_COLUMNS} ${PEOPLE_FROM}
      WHERE m.account_id=$1 AND ${TALK_FOLDERS}
      ORDER BY COALESCE(m.sent_at, m.created_at) DESC, m.id DESC LIMIT ${PEOPLE_WINDOW}`,
    [await accountId(), viewer.userId],
  )).rows;
  return groupPeople(rows.map(toRow));
}

/**
 * Вся переписка с одним собеседником по порядку, независимо от темы. Ключ
 * проверяется тем же правилом, что строил список: в ленту контакта не попадёт
 * письмо общего адреса, в ленту адреса — письмо другого человека.
 */
export async function personFeed(viewer: MailViewer, key: string): Promise<MailMessageDetail[] | null> {
  const parsed = parsePersonKey(key);
  if (!parsed) return null;
  const byContact = 'contactId' in parsed;
  const rows = (await pool.query(
    `SELECT ${PEOPLE_COLUMNS} ${PEOPLE_FROM}
      WHERE m.account_id=$1 AND ${TALK_FOLDERS} AND ${byContact
        ? 'm.contact_id=$3::bigint'
        : `((m.direction='in' AND lower(btrim(m.from_email))=$3) OR (m.direction='out' AND lower(btrim(m.to_addrs->0->>'email'))=$3))`}
      ORDER BY COALESCE(m.sent_at, m.created_at) DESC, m.id DESC LIMIT ${PERSON_FEED_MAX * 2}`,
    [await accountId(), viewer.userId, byContact ? parsed.contactId : parsed.email],
  )).rows;
  const ids = rows.map(toRow).filter((row) => personKey(row) === key).slice(0, PERSON_FEED_MAX).map((row) => row.id);
  // Лента показывает новый текст письма (chat) — полное тело и HTML сюда не нужны:
  // двести писем с вёрсткой весили бы мегабайты. Письмо целиком открывается в переписке.
  return (await getMessagesByIds(viewer, ids)).map((m) => ({ ...m, bodyText: '', bodyHtml: null, attachments: [] }));
}
