/**
 * Письма в ленте контрагента: свои ящики + рабочие ящики коллег (GitLab #293).
 *
 * Было: лента показывала письма только из ящиков смотрящего. Что клиенту
 * ответил коллега или поддержка, из карточки было не узнать.
 *
 * Стало: к своим письмам добавляются письма рабочих ящиков коллег — подключений
 * с отметкой team_feed (0279) и ящиков поддержки (support_line). Видимость
 * определяет право на запись контрагента, а не владение ящиком: контакт письма
 * обязан быть среди записей, видимых смотрящему.
 *
 * Чего здесь нет намеренно:
 *  - личные подключения без отметки в общую ленту не попадают;
 *  - письма коллег берём только по явной привязке contact_id (её ставит приём
 *    почты) — подбор «по адресу» остаётся за своими ящиками: он тяжёлый и на
 *    чужой почте давал бы ложные совпадения;
 *  - чтение ничего не пишет: отметка «прочитано» у владельца ящика не меняется.
 */
import { contactEmailMatchSql } from '../email/contact-address.js';
import { pool } from '../db.js';
import { hiddenFieldForMemberSql } from '../permissions.js';
import { readScopeOf } from '../dev/project-access.js';
import { recordReadScopeSql, type Viewer } from '../records.js';

/** Сколько текста письма отдаём в ленту: остальное — в самом письме. */
export const FEED_TEXT_MAX = 20_000;

/** Письмо лежит в рабочем ящике: отметка «Рабочий ящик» или ящик поддержки. */
export function teamBoxSql(alias = 'm'): string {
  return `EXISTS (SELECT 1 FROM email_imap_accounts ta
    WHERE ta.id=${alias}.imap_account_id AND ta.account_id=${alias}.account_id
      AND (ta.team_feed OR ta.support_line))`;
}

export interface MailParty { name: string | null; email: string }

export interface ContactMailRow {
  messageId: number;
  /** Message-ID письма: одно письмо в двух ящиках показываем один раз. */
  rfcId: string | null;
  subject: string;
  text: string | null;
  direction: 'in' | 'out';
  createdAt: string;
  recordId: number;
  recordTitle: string;
  /** Письмо из ящика самого смотрящего. */
  mine: boolean;
  /** Владелец ящика: сотрудник, который вёл эту переписку. */
  userId: number;
  userName: string;
  /** Адрес ящика, в котором лежит письмо. */
  mailbox: string;
  fromName: string | null;
  fromEmail: string;
  to: MailParty[];
  cc: MailParty[];
  attachments: number;
}

export interface ContactMailAttachment { id: number; filename: string; mimeType: string | null; sizeBytes: number | null }
export interface ContactMailMessage extends ContactMailRow { files: ContactMailAttachment[] }

const USER_NAME = `COALESCE(NULLIF(btrim(COALESCE(bu.name,'') || ' ' || COALESCE(bu.surname,'')), ''), bu.login)`;
export const MAIL_COLUMNS = `m.id AS "messageId", m.message_id AS "rfcId", m.subject, left(m.body_text, ${FEED_TEXT_MAX}) AS text, m.direction,
  COALESCE(m.sent_at,m.created_at) AS "createdAt",
  box.user_id AS "userId", ${USER_NAME} AS "userName",
  COALESCE(NULLIF(m.source_address,''), box.email_address) AS mailbox,
  m.from_name AS "fromName", m.from_email AS "fromEmail", m.to_addrs AS "to", m.cc_addrs AS "cc",
  (SELECT count(*)::int FROM email_attachments ea WHERE ea.message_id=m.id AND ea.content_id IS NULL) AS attachments`;
/** Черновики, корзина и неотправленное — не переписка. */
export const SENT_OR_RECEIVED = `m.folder NOT IN ('drafts','trash','outbox','spam') AND (m.direction='in' OR m.sent_at IS NOT NULL)`;

function parties(value: unknown): MailParty[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): MailParty[] => {
    const email = typeof item?.email === 'string' ? item.email.trim() : '';
    return email ? [{ name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : null, email }] : [];
  });
}

export function mailRowOf(raw: Record<string, unknown>): ContactMailRow {
  return {
    messageId: Number(raw.messageId),
    rfcId: typeof raw.rfcId === 'string' && raw.rfcId ? raw.rfcId : null,
    subject: String(raw.subject ?? ''),
    text: typeof raw.text === 'string' ? raw.text : null,
    direction: raw.direction === 'out' ? 'out' : 'in',
    createdAt: raw.createdAt as string,
    recordId: Number(raw.recordId),
    recordTitle: String(raw.recordTitle ?? ''),
    mine: raw.mine === true,
    userId: Number(raw.userId),
    userName: String(raw.userName ?? ''),
    mailbox: String(raw.mailbox ?? ''),
    fromName: typeof raw.fromName === 'string' && raw.fromName ? raw.fromName : null,
    fromEmail: String(raw.fromEmail ?? ''),
    to: parties(raw.to),
    cc: parties(raw.cc),
    attachments: Number(raw.attachments ?? 0),
  };
}

/**
 * Одно письмо, лежащее в двух ящиках (клиент написал сразу двоим, или коллега
 * в копии), в ленте стоит один раз. Свой экземпляр важнее чужого: его можно
 * открыть в «Почте» и ответить. Порядок входа сохраняется.
 */
export function dedupeMail<T extends { rfcId: string | null; fromEmail: string; mine: boolean }>(rows: readonly T[]): T[] {
  // Ключ — Message-ID вместе с отправителем: чужое письмо с подделанным
  // Message-ID не должно вытеснить из ленты настоящее.
  const keyOf = (row: T): string | null => (row.rfcId ? `${row.rfcId}\n${row.fromEmail.trim().toLowerCase()}` : null);
  const best = new Map<string, T>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key == null) continue;
    const seen = best.get(key);
    if (!seen || (row.mine && !seen.mine)) best.set(key, row);
  }
  return rows.filter(row => { const key = keyOf(row); return key == null || best.get(key) === row; });
}

/**
 * Кому отдаём письма коллег. Чужая переписка — только сотрудникам: внешний
 * пользователь аккаунта (клиент с доступом к своей карточке) её не видит.
 * Участнику, от которого скрыт адрес контакта, письма коллег тоже не отдаём: в
 * них этот адрес и стоит (то же правило у «Почты», email/contact-visibility.ts).
 */
export function teamGateSql(viewer: Viewer, contactTypeIdExpr: string): string {
  if (!viewer.isStaff) return 'FALSE';
  if (viewer.role !== 'member') return 'TRUE';
  return `(NOT ${hiddenFieldForMemberSql(contactTypeIdExpr, "'email'")} AND NOT ${hiddenFieldForMemberSql(contactTypeIdExpr, "'emails'")})`;
}

/**
 * Письма по контрагенту, его сотрудникам и связанным записям.
 * `messageId` сужает выборку до одного письма — тем же правилом, что и лента:
 * письмо и его вложения нельзя получить в обход неё.
 */
async function queryContactMail(
  contactId: number, viewer: Viewer, limit: number, messageId?: number,
): Promise<ContactMailRow[]> {
  const params: unknown[] = [contactId, limit];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  params.push(viewer.userId);
  const me = `$${params.length}`;
  const teamGate = teamGateSql(viewer, 'c.object_type_id');
  let only = '';
  if (messageId != null) { params.push(messageId); only = `AND m.id=$${params.length}`; }
  const rows = (await pool.query(`WITH related AS (
      SELECT $1::bigint AS id
      UNION SELECT r.id FROM records r WHERE r.counterparty_id = $1 AND r.deleted_at IS NULL
      UNION SELECT CASE WHEN l.from_id = $1 THEN l.to_id ELSE l.from_id END
        FROM record_links l WHERE l.from_id = $1 OR l.to_id = $1
    ), visible AS (SELECT r.* FROM records r JOIN related x ON x.id=r.id
                   WHERE r.deleted_at IS NULL ${scope}),
    contacts AS (
      SELECT r.id,r.title,r.data,r.account_id,r.object_type_id FROM visible r JOIN object_types ot ON ot.id=r.object_type_id
      WHERE ot.key IN ('contact','counterparty')
    ), addresses AS MATERIALIZED (
      SELECT DISTINCT c.id,c.title,lower(btrim(a.address)) AS email
      FROM contacts c CROSS JOIN LATERAL regexp_split_to_table(
        concat_ws(E'\\n',c.data->>'email',c.data->>'emails'), E'[,;\\n]+') a(address)
      WHERE btrim(a.address) <> '' AND NOT EXISTS (
        SELECT 1 FROM records r JOIN object_types ot ON ot.id=r.object_type_id
        WHERE ot.key IN ('contact','counterparty') AND r.deleted_at IS NULL
          AND r.id NOT IN (SELECT id FROM contacts) AND ${contactEmailMatchSql('a.address')}
      )
    ), found AS (
      -- Свои ящики: привязка к контакту или совпадение адреса.
      SELECT ${MAIL_COLUMNS}, TRUE AS mine, matched.id AS "recordId", matched.title AS "recordTitle"
      FROM email_messages m
      JOIN email_mailboxes box ON box.id=m.mailbox_id AND box.account_id=m.account_id AND box.user_id=${me}
      JOIN users bu ON bu.id=box.user_id
      JOIN LATERAL (
        SELECT c.id,c.title FROM contacts c WHERE c.id=m.contact_id
        UNION
        SELECT a.id,a.title FROM addresses a WHERE m.contact_id IS NULL AND (
          (m.direction='in' AND lower(btrim(m.from_email))=a.email) OR
          (m.direction='out' AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.to_addrs||m.cc_addrs) dest
                                         WHERE lower(btrim(dest->>'email'))=a.email)))
        ORDER BY id LIMIT 1
      ) matched ON true
      WHERE ${SENT_OR_RECEIVED} ${only}
      UNION ALL
      -- Рабочие ящики коллег: только письма, привязанные к видимому контакту.
      SELECT ${MAIL_COLUMNS}, FALSE AS mine, c.id AS "recordId", c.title AS "recordTitle"
      FROM contacts c
      JOIN email_messages m ON m.contact_id=c.id AND m.account_id=c.account_id
      JOIN email_mailboxes box ON box.id=m.mailbox_id AND box.account_id=m.account_id AND box.user_id<>${me}
      JOIN users bu ON bu.id=box.user_id
      WHERE ${teamGate} AND ${teamBoxSql('m')} AND ${SENT_OR_RECEIVED} ${only}
    )
    SELECT * FROM found ORDER BY "createdAt" DESC, "messageId" DESC LIMIT $2`, params)).rows;
  return rows.map(mailRowOf);
}

/** Письма ленты контрагента: свои и рабочих ящиков коллег, без повторов. */
export async function contactMail(contactId: number, viewer: Viewer, limit: number): Promise<ContactMailRow[]> {
  // Копия письма в ящике коллеги занимает место в выборке и потом склеивается:
  // берём с запасом и режем уже после склейки, иначе лента вышла бы короче.
  return dedupeMail(await queryContactMail(contactId, viewer, limit * 2)).slice(0, limit);
}

/**
 * Одно письмо из ленты контрагента с перечнем вложений. null — письма в ленте
 * этого смотрящего нет (чужой личный ящик, невидимый контакт, корзина).
 */
export async function contactMailMessage(
  contactId: number, viewer: Viewer, messageId: number,
): Promise<ContactMailMessage | null> {
  const row = (await queryContactMail(contactId, viewer, 1, messageId))[0];
  if (!row) return null;
  const files = (await pool.query(
    `SELECT id, filename, mime_type AS "mimeType", size_bytes AS "sizeBytes"
       FROM email_attachments WHERE message_id=$1 AND content_id IS NULL ORDER BY id`, [messageId],
  )).rows.map((f): ContactMailAttachment => ({
    id: Number(f.id), filename: String(f.filename), mimeType: f.mimeType ?? null,
    sizeBytes: f.sizeBytes == null ? null : Number(f.sizeBytes),
  }));
  return { ...row, files };
}

/** Вложение письма из ленты: права те же, что у самого письма. */
export async function contactMailAttachment(
  contactId: number, viewer: Viewer, messageId: number, attachmentId: number,
): Promise<{ filename: string; mimeType: string | null; storageKey: string } | null> {
  if (!(await queryContactMail(contactId, viewer, 1, messageId))[0]) return null;
  const row = (await pool.query(
    `SELECT filename, mime_type AS "mimeType", storage_key AS "storageKey"
       FROM email_attachments WHERE id=$1 AND message_id=$2 AND storage_key IS NOT NULL`,
    [attachmentId, messageId],
  )).rows[0] as { filename: string; mimeType: string | null; storageKey: string } | undefined;
  return row ?? null;
}
