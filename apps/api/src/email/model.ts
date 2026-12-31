import { assertMailImageFormats } from './mail-brand.js';
import { chatParts, type ChatParts } from './chat-text.js';
import { contactEmailMatchSql } from './contact-address.js';
import { scopeCond } from './mail-scope-sql.js';
import { hiddenFieldForMemberSql } from '../permissions.js';
import type pg from 'pg';
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { decodeHtmlEntities } from '../html-entities.js';
import { senderFor, assertCanSend, stopQueued, type StopOutcome } from './outbox-send.js';
import { copyMessageAttachments } from './compose-attachments.js';
import { attachRecordFiles, linkSentToRecord } from './record-mail.js';
import { logger } from '../logger.js';
import { claimMailbox } from './mailbox-claim.js';
import { i18n, isMailBrandKey, type MailBrandKey, t as tr } from '@avateam/shared';
import { recordReadScopeSql } from '../records.js';
import type { Role } from '../auth/sessions.js';
import { clientCorrespondenceSql, visibleContactJoinSql, visibleContactOrgJoinSql, contactReaderOf, type ContactReader } from './contact-visibility.js';
import {
  EMPTY_FILTER, threadHavingSql, messageWhereSql, isEmptyFilter,
  type MailQueryFilter,
} from './mail-query-filter.js';

// Модуль «Почта»: почтовый клиент. Почта личная — каждый пользователь видит
// только свой ящик (email_mailboxes по account_id+user_id). Роль НЕ расширяет
// видимость (в отличие от records/RBAC). Все запросы скоупятся mailbox_id.
// Параметризованный SQL везде.

// ─── Контракт (camelCase в JSON; совпадает с фронтом) ─────────────────────────

export type MailFolderKey = 'inbox' | 'sent' | 'drafts' | 'starred' | 'archive' | 'trash' | 'outbox' | 'spam';

export interface MailFolder {
  key: MailFolderKey;
  name: string;
  unread: number;          // непрочитанных в выбранном ящике
  total: number;           // писем в выбранном ящике
  totalAll: number;        // писем в папке по всем ящикам — чтобы показать, сколько скрыто
}

/**
 * Выбранный ящик для чтения почты. Отдельный тип, потому что вариантов три:
 * все ящики, конкретный ящик и письма без ящика (внутренние/историческое
 * наполнение) — последние иначе молча пропадали бы из любого списка.
 */
export type MailScope =
  | { kind: 'all' }
  // emails — адреса ВСЕХ подключённых ящиков: нужны, чтобы «Без ящика» не считал
  // письма, которые по адресу уже отнесены к какому-то ящику (иначе двойной учёт).
  | { kind: 'box'; id: number; email: string }
  | { kind: 'unassigned'; emails: string[] };

/** Сырое значение ?account= из запроса. */
export type MailScopeInput = number | 'unassigned' | null;

export interface MailAddress {
  name: string | null;
  email: string;
}

export interface MailAttachment {
  id: number;
  filename: string;
  mimeType: string;
  size: number;
  /** Content-ID встроенной картинки (без угловых скобок), иначе null. */
  contentId: string | null;
  /** Картинка, на которую ссылается текст письма (cid:…), — её показывает
   *  само письмо, в списке вложений она лишняя. */
  inline: boolean;
}

export interface MailMessage {
  id: number;
  folder: MailFolderKey;
  direction: 'in' | 'out';
  from: MailAddress;
  to: MailAddress[];
  subject: string;
  preview: string;
  date: string;
  unread: boolean;
  starred: boolean;
  hasAttachments: boolean;
  isClient: boolean;
  contactId: number | null;
  contactName: string | null;
  labelIds: number[];
  mailboxEmail: string | null;  // на какой подключённый ящик пришло (для режима «Все ящики»)
  /** Текст последней ошибки отправки (письма в «Исходящих»); null — ошибок нет. */
  sendError: string | null;
  deliveryUnconfirmed?: boolean;
  /**
   * Когда письмо из «Исходящих» уйдёт (конец задержки отправки или следующая
   * попытка); null — не в «Исходящих» или попытки кончились.
   */
  sendAt: string | null;
}

export interface MailMessageDetail extends MailMessage {
  bodyText: string;
  bodyHtml: string | null;
  cc: MailAddress[];
  bcc: MailAddress[];
  attachments: MailAttachment[];
  threadId: string | null;
  /** Фирменное оформление письма; null — без него. */
  brand: MailBrandKey | null;
  /** Режим «Чат»: новый текст письма отдельно от цитат и подписи (chat-text.ts). */
  chat: ChatParts;
  /** Организация (контрагент) контакта письма, если сотрудник её видит; null — не указана. */
  contactOrg: { id: number; name: string } | null;
}

/** Тред (цепочка переписки): группа писем папки по thread_id (как в Gmail/Outlook). */
export interface MailThread {
  threadId: string;
  subject: string;
  last: MailAddress;
  date: string;
  count: number;
  unread: number;
  starred: boolean;
  hasAttachments: boolean;
  isClient: boolean;
  preview: string;
  folder: MailFolderKey;
  contactId: number | null;
  contactName: string | null;
  labelIds: number[];
  messageIds: number[];
  mailboxEmail: string | null;  // ящик-получатель ветки (null — если писем несколько ящиков)
}

/** Метка/ярлык письма (личная, скоуп account+user). */
export interface MailLabel {
  id: number;
  name: string;
  color: string;
}

/** Поля метки, редактируемые через PATCH (частичное обновление). */
export interface MailLabelPatch {
  name?: string;
  color?: string;
}

/** Подсказка автодополнения адреса при наборе получателя. */
export interface MailContactSuggestion {
  name: string | null;
  email: string;
}

/** Массовые действия над выборкой писем (как в Gmail/Outlook). */
export type MailBatchAction =
  | 'read' | 'unread' | 'star' | 'unstar' | 'archive' | 'trash' | 'move';

export interface MailSendInput {
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: number | null;
  draftId?: number | null;
  accountId?: number | null;  // из какого подключённого ящика шлём (email_imap_accounts.id)
  /** Пересылка: письмо своего ящика, чьи вложения уходят вместе с новым. */
  forwardOf?: number | null;
  /**
   * Запись, из окна которой пишут (GitLab #127): письмо ложится в её ленту.
   * Права на запись проверяет маршрут (record-mail.ts, assertMailRecord).
   */
  recordId?: number | null;
  /** Файлы этой записи (record_attachments.id) — вложениями письма. */
  recordAttachmentIds?: number[];
  /** Фирменное оформление (шапка и подвал при отправке); null — без него. */
  brand?: MailBrandKey | null;
}

// Перечислимые значения настроек (источник правды для валидации и контракта).
export type MailDensity = 'comfortable' | 'compact';
export type MailReadingPane = 'right' | 'bottom' | 'off';
export type MailDefaultSort = 'date_desc' | 'date_asc' | 'sender' | 'subject' | 'unread_first';
export type MailSendShortcut = 'enter' | 'mod_enter' | 'none';

const MAIL_DENSITIES: readonly MailDensity[] = ['comfortable', 'compact'];
const MAIL_READING_PANES: readonly MailReadingPane[] = ['right', 'bottom', 'off'];
const MAIL_DEFAULT_SORTS: readonly MailDefaultSort[] = [
  'date_desc', 'date_asc', 'sender', 'subject', 'unread_first',
];
const MAIL_SEND_SHORTCUTS: readonly MailSendShortcut[] = ['enter', 'mod_enter', 'none'];

/**
 * Настройки почтового ящика пользователя (глубокие, как Gmail/Outlook).
 * email — read-only (колонка); displayName/signature — колонки; остальное — JSONB settings.
 */
export interface MailSettings {
  email: string;
  displayName: string;
  signature: string;
  density: MailDensity;
  readingPane: MailReadingPane;
  threadView: boolean;
  markReadOnOpen: boolean;
  defaultSort: MailDefaultSort;
  previewLines: number;
  undoSendSeconds: number;
  quoteOnReply: boolean;
  sendShortcut: MailSendShortcut;
  requestReadReceipt: boolean;
  autoReplyEnabled: boolean;
  autoReplyFrom: string | null;
  autoReplyTo: string | null;
  autoReplySubject: string;
  autoReplyText: string;
  notifyNewMail: boolean;
  /** Показывать в папках только реальные переписки (без полок рассылок). */
  onlyConversations: boolean;
  /** Оформление нового письма по умолчанию; null — без оформления. */
  defaultBrand: MailBrandKey | null;
}

/** Все поля настроек, редактируемые через PUT (частичное обновление). email НЕ редактируется. */
export type MailSettingsInput = Omit<MailSettings, 'email'>;

/** Часть редактируемых настроек (PUT body): любое подмножество, мёржится с текущими. */
export type MailSettingsPatch = Partial<MailSettingsInput>;

/** Контекст видимости. role оставлен для совместимости сигнатур, но почта личная. */
export interface MailViewer {
  userId: number;
  role: string;
}

// ─── Папки: фиксированный порядок и заголовки ─────────────────────────────────

// Папки, физически хранимые в folder. 'starred' — виртуальная (is_starred).
type StoredFolder = 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash' | 'outbox' | 'spam';

const STORED_FOLDERS: readonly StoredFolder[] = ['inbox', 'sent', 'drafts', 'archive', 'trash', 'outbox', 'spam'];

const FOLDER_ORDER: readonly MailFolderKey[] = [
  'inbox', 'starred', 'outbox', 'sent', 'drafts', 'archive', 'spam', 'trash',
];

const FOLDER_NAMES: Record<MailFolderKey, string> = {
  inbox: i18n('Входящие'),
  starred: i18n('Помеченные'),
  outbox: i18n('Исходящие'),
  sent: i18n('Отправленные'),
  drafts: i18n('Черновики'),
  archive: i18n('Архив'),
  spam: i18n('Спам'),
  trash: i18n('Корзина'),
};

const PREVIEW_LEN = 140;
const LIST_LIMIT = 100;
const THREAD_LIST_LIMIT = 100;        // лимит числа тредов в выдаче listThreads
const SUGGEST_LIMIT = 8;              // лимит подсказок автодополнения адресов
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HTML_MAX_LEN = 100_000;     // разумный лимит размера HTML-тела письма
export const SIGNATURE_MAX_LEN = 300_000; // лимит подписи: HTML + встроенный логотип (data:URI ~4/3 размера файла)
const DISPLAY_NAME_MAX_LEN = 200;       // лимит длины отображаемого имени
const AUTO_REPLY_TEXT_MAX_LEN = 4000;   // лимит длины текста автоответа
const AUTO_REPLY_SUBJECT_MAX_LEN = 200; // лимит длины темы автоответа
const PREVIEW_LINES_MIN = 1;            // мин. число строк превью в списке
const PREVIEW_LINES_MAX = 3;            // макс. число строк превью в списке
const UNDO_SEND_MAX = 60;               // верхний предел задержки undo send (сек)
// Допустимый набор значений задержки undo send (как в Gmail); иначе clamp 0..60.
const UNDO_SEND_PRESETS: readonly number[] = [0, 5, 10, 20, 30];
const LABEL_NAME_MAX_LEN = 100;   // лимит длины имени метки
const DEFAULT_LABEL_COLOR = '#3d85c6';        // цвет метки по умолчанию
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;         // валидный hex-цвет метки (#rrggbb)
const SINGLE_THREAD_PREFIX = 'single:';       // префикс синтетического треда из одного письма

// ─── Внутренние утилиты ───────────────────────────────────────────────────────

interface Mailbox {
  id: number;
  emailAddress: string;
  displayName: string | null;
  signature: string;
  settings: unknown; // сырой JSONB настроек (валидируется в toSettings)
}

/** Узнать почтовый ящик пользователя; создать дефолтный по логину, если нет. */
async function mailboxFor(viewer: MailViewer): Promise<Mailbox> {
  const acc = await accountId();
  const existing = (await pool.query(
    `SELECT id, email_address AS "emailAddress", display_name AS "displayName",
            COALESCE(signature, '') AS signature, COALESCE(settings, '{}'::jsonb) AS settings
       FROM email_mailboxes WHERE account_id=$1 AND user_id=$2 ORDER BY id LIMIT 1`,
    [acc, viewer.userId]
  )).rows[0] as Mailbox | undefined;
  if (existing) return existing;

  // Дефолтный ящик: адрес по логину (латиница/число), display_name по имени.
  const u = (await pool.query(
    `SELECT login, (name || ' ' || surname) AS name FROM users WHERE id=$1`,
    [viewer.userId]
  )).rows[0] as { login: string; name: string } | undefined;
  const login = u?.login ?? `user${viewer.userId}`;
  const localPart = /^[a-zA-Z0-9._-]+$/.test(login) ? login : `user${viewer.userId}`;
  const emailAddress = `${localPart}@avateam.ru`;
  const displayName = (u?.name ?? '').trim() || null;

  // Адрес по логину может принадлежать другому сотруднику — тогда ящик
  // получает user<id>@, а не чужую почту (аудит 16.10.2026, M13).
  const claimed = await claimMailbox(pool, {
    accountId: acc, userId: viewer.userId, address: emailAddress, displayName, explicit: false,
  });
  const created = (await pool.query(
    `SELECT id, email_address AS "emailAddress", display_name AS "displayName",
            COALESCE(signature, '') AS signature, COALESCE(settings, '{}'::jsonb) AS settings
       FROM email_mailboxes WHERE id = $1`,
    [claimed.id]
  )).rows[0] as Mailbox;
  return created;
}

/** id ящика пользователя (создаётся при первом обращении) — для маршрутов вложений. */
export async function ownMailboxId(viewer: MailViewer): Promise<number> {
  return (await mailboxFor(viewer)).id;
}

/** Распарсить список адресов: split по запятой/точке-с-запятой, trim, валидные email. */
function parseAddressList(raw: string | undefined | null): MailAddress[] {
  if (!raw) return [];
  return raw
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && EMAIL_RE.test(s))
    .map((email): MailAddress => ({ name: null, email }));
}

/**
 * Грубое преобразование HTML → plain-text для preview/поиска (НЕ для рендера).
 * <br>/<p>/<div> → перевод строки, остальные теги удаляются, базовые entity
 * декодируются, пробелы схлопываются. Санитизацией не занимается.
 */
function htmlToPlainText(html: string): string {
  return html
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    // Сущности разбирает общий декодер: пять штук вручную не покрывали ни
    // «&laquo;» с «&mdash;», ни числовые вроде «&#160;».
    .replace(/&[#a-z0-9]+;/gi, (m) => decodeHtmlEntities(m))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .trim();
}

/**
 * body_text для хранения: непустой text используется как есть; если text пуст,
 * но есть html — генерируем plain-text из html (для preview/поиска).
 */
function deriveBodyText(text: string, html: string | undefined): string {
  if (text.trim().length > 0) return text;
  if (html && html.length > 0) return htmlToPlainText(html);
  return text;
}

/** Нормализовать входной html: пустую строку трактуем как отсутствие; обрезаем по лимиту. */
function normalizeHtml(html: string | undefined): string | null {
  if (html == null) return null;
  assertMailImageFormats(html);
  const trimmed = html.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length > HTML_MAX_LEN ? trimmed.slice(0, HTML_MAX_LEN) : trimmed;
}

/** Превью: первые ~PREVIEW_LEN символов body_text одной строкой. */
function previewOf(bodyText: string): string {
  const oneLine = (bodyText ?? '').replace(/\s+/g, ' ').trim();
  return oneLine.length > PREVIEW_LEN ? `${oneLine.slice(0, PREVIEW_LEN)}…` : oneLine;
}

/** Привести JSONB-массив адресов к MailAddress[] (защита от мусора). */
function toAddresses(raw: unknown): MailAddress[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object')
    .map((a): MailAddress => ({
      name: typeof a.name === 'string' ? a.name : null,
      email: typeof a.email === 'string' ? a.email : '',
    }))
    .filter((a) => a.email.length > 0);
}

function isoOf(value: Date | string | null): string {
  if (value == null) return '';
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

// Сырая строка письма из БД (для маппинга в MailMessage).
interface MessageRow {
  id: number;
  folder: StoredFolder;
  direction: 'in' | 'out';
  fromName: string | null;
  fromEmail: string;
  toAddrs: unknown;
  ccAddrs: unknown;
  bccAddrs?: unknown;
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
  isRead: boolean;
  isStarred: boolean;
  threadId: string | null;
  sentAt: Date | string | null;
  createdAt: Date | string;
  hasAttachments: boolean;
  isClient: boolean;
  contactId: number | null;
  contactName: string | null;
  labelIds: unknown;
  mailboxEmail: string | null;
  sendError: string | null;
  deliveryUnconfirmed?: boolean;
  sendAt?: Date | string | null;
  contactOrgId?: number | string | null;
  contactOrgName?: string | null;
  brand?: string | null;
  category?: string | null;
}

const messageSelect = (viewer: ContactReader, params: unknown[]): string => `
  SELECT m.id, m.folder, m.direction,
         m.from_name AS "fromName", m.from_email AS "fromEmail",
         m.to_addrs AS "toAddrs", m.cc_addrs AS "ccAddrs", m.bcc_addrs AS "bccAddrs",
         m.subject, m.body_text AS "bodyText", m.body_html AS "bodyHtml",
         m.is_read AS "isRead", m.is_starred AS "isStarred",
         m.thread_id AS "threadId", m.sent_at AS "sentAt", m.created_at AS "createdAt",
         m.brand, m.category,
         -- Вложением считаем файл, который человек приложил, а не картинку из
         -- подписи: у встроенных есть content_id, они подтягиваются телом
         -- письма. Из 361 вложения 163 такие — фильтр «Со вложением» показывал
         -- переписку, где приложен только логотип отправителя.
         EXISTS (SELECT 1 FROM email_attachments a
                  WHERE a.message_id = m.id AND a.content_id IS NULL) AS "hasAttachments",
         ${clientCorrespondenceSql(viewer,params)} AS "isClient",
         c.id AS "contactId", c.title AS "contactName",
         COALESCE(
           (SELECT array_agg(eml.label_id ORDER BY eml.label_id)
              FROM email_message_labels eml WHERE eml.message_id = m.id),
           '{}'::bigint[]
         ) AS "labelIds",
         ia.imap_user AS "mailboxEmail", m.send_error AS "sendError",
         (m.folder='outbox' AND m.next_send_at IS NULL AND m.send_claimed_at IS NOT NULL) AS "deliveryUnconfirmed",
         CASE WHEN m.folder = 'outbox' THEN m.next_send_at END AS "sendAt",
         org.id AS "contactOrgId", org.title AS "contactOrgName"
    FROM email_messages m
    ${visibleContactJoinSql(viewer,params)}
    ${visibleContactOrgJoinSql(viewer,params)}
    LEFT JOIN email_imap_accounts ia ON ia.id = m.imap_account_id
`;

/**
 * Выборка для СПИСКОВ: тело письма урезано до превью, разметка не отдаётся.
 *
 * В списке видно только первые строки, а уезжало целиком: письма с картинками
 * и подписями весят десятки килобайт каждое, и сотня переписок превращалась в
 * мегабайты трафика ради текста, который никто не читает до открытия.
 * Полное тело отдаёт getMessage и getThread.
 */
const listMessageSelect = (isClientSql: string, contactJoin: string): string => `
  SELECT m.id, m.folder, m.direction,
         m.from_name AS "fromName", m.from_email AS "fromEmail",
         m.to_addrs AS "toAddrs", m.cc_addrs AS "ccAddrs",
         m.subject, left(m.body_text, 200) AS "bodyText", NULL AS "bodyHtml",
         m.is_read AS "isRead", m.is_starred AS "isStarred",
         m.thread_id AS "threadId", m.sent_at AS "sentAt", m.created_at AS "createdAt",
         m.brand,
         -- Вложением считаем файл, который человек приложил, а не картинку из
         -- подписи: у встроенных есть content_id, они подтягиваются телом
         -- письма. Из 361 вложения 163 такие — фильтр «Со вложением» показывал
         -- переписку, где приложен только логотип отправителя.
         EXISTS (SELECT 1 FROM email_attachments a
                  WHERE a.message_id = m.id AND a.content_id IS NULL) AS "hasAttachments",
         ${isClientSql} AS "isClient",
         c.id AS "contactId", c.title AS "contactName",
         COALESCE(
           (SELECT array_agg(eml.label_id ORDER BY eml.label_id)
              FROM email_message_labels eml WHERE eml.message_id = m.id),
           '{}'::bigint[]
         ) AS "labelIds",
         ia.imap_user AS "mailboxEmail", m.send_error AS "sendError",
         (m.folder='outbox' AND m.next_send_at IS NULL AND m.send_claimed_at IS NOT NULL) AS "deliveryUnconfirmed",
         CASE WHEN m.folder = 'outbox' THEN m.next_send_at END AS "sendAt"
    FROM email_messages m
    ${contactJoin}
    LEFT JOIN email_imap_accounts ia ON ia.id = m.imap_account_id
`;

/**
 * Место в списке, после которого грузить следующую страницу («Показать ещё»).
 *
 * Список упорядочен так: закреплённые звездой письма/ветки первыми, затем по
 * дате (с точностью до миллисекунды — так дата уходит клиенту), затем по ключу.
 * Курсор — эти три значения у последней строки уже показанной страницы.
 * Было (аудит 16.10.2026, M11): видны только 100 последних веток, остальные
 * недостижимы ничем, кроме поиска.
 *
 * До 01.12.2026 первыми шли клиенты. Клиентские ветки копились с августа, и к
 * декабрю 32 штуки закрывали всю свежую почту — владелец решил, что письма с
 * Outlook не приходят. Клиентов собирает полка «Клиенты», а сверху во
 * «Входящих» стоит только то, что человек закрепил сам.
 */
export interface ListCursor {
  pinned: boolean;
  at: string;     // ISO-момент последней строки
  key: string;    // threadId ветки или id письма (плоский список)
}

/**
 * Условие «после курсора» для выборки с колонками "pinned", "lastAt" и
 * ключом keySql. Ключи веток сравниваются в COLLATE "C" — так же, как их
 * сортирует listThreads в памяти (побайтно), иначе страницы разошлись бы.
 */
function afterCursorSql(params: unknown[], cursor: ListCursor, keySql: string, keyCast: string): string {
  params.push(cursor.pinned, cursor.at, cursor.key);
  const c = `$${params.length - 2}::boolean`;
  const t = `$${params.length - 1}::timestamptz`;
  const k = `$${params.length}${keyCast}`;
  return `((NOT "pinned" AND ${c})
      OR ("pinned" = ${c} AND ("lastAt" < ${t} OR ("lastAt" = ${t} AND ${keySql} < ${k}))))`;
}

/** Побайтное сравнение ключей по убыванию — как COLLATE "C" DESC в SQL. */
function compareKeysDesc(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? 1 : -1;
}

/** Привести массив id меток из БД к number[] (защита от мусора/NULL). */
function toLabelIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((v) => Number(v))
    .filter((v): v is number => Number.isInteger(v));
}

/** Маппинг строки БД → MailMessage (folder отдаём как MailFolderKey). */
function toMessage(row: MessageRow): MailMessage {
  return {
    id: Number(row.id),
    folder: row.folder,
    direction: row.direction,
    from: { name: row.fromName, email: row.fromEmail },
    to: toAddresses(row.toAddrs),
    subject: row.subject,
    preview: previewOf(row.bodyText),
    date: isoOf(row.sentAt ?? row.createdAt),
    unread: !row.isRead,
    starred: row.isStarred,
    hasAttachments: row.hasAttachments,
    isClient: row.isClient,
    contactId: row.contactId == null ? null : Number(row.contactId),
    contactName: row.contactName ?? null,
    labelIds: toLabelIds(row.labelIds),
    mailboxEmail: row.mailboxEmail ?? null,
    sendError: row.sendError ?? null,
    deliveryUnconfirmed: row.deliveryUnconfirmed ?? false,
    sendAt: row.sendAt == null ? null : isoOf(row.sendAt),
  };
}

// ─── Принадлежность письма ящику ──────────────────────────────────────────────

/**
 * Разобрать ?account= в скоуп. Чужой/несуществующий ящик не роняет запрос и не
 * притворяется фильтром: возвращаем «все ящики», а вызывающий код сообщает об
 * этом фронту (иначе пользователь видел бы пустоту без объяснения).
 */
export async function resolveScope(viewer: MailViewer, raw: MailScopeInput): Promise<MailScope> {
  if (raw == null) return { kind: 'all' };
  if (raw === 'unassigned') return { kind: 'unassigned', emails: await boxEmails(viewer) };
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT id, imap_user AS "imapUser" FROM email_imap_accounts
      WHERE id=$1 AND account_id=$2 AND user_id=$3 LIMIT 1`,
    [raw, acc, viewer.userId]
  )).rows[0] as { id: number; imapUser: string } | undefined;
  if (!row) return { kind: 'all' };
  return { kind: 'box', id: Number(row.id), email: row.imapUser.toLowerCase() };
}

/** Адреса всех подключённых ящиков сотрудника (в нижнем регистре). */
async function boxEmails(viewer: MailViewer): Promise<string[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT lower(imap_user) AS email FROM email_imap_accounts
      WHERE account_id=$1 AND user_id=$2`,
    [acc, viewer.userId]
  )).rows as { email: string }[];
  return rows.map((r) => r.email);
}

// ─── Папки ────────────────────────────────────────────────────────────────────

interface FolderCounts { total: number; unread: number; totalAll: number; }
const EMPTY_COUNTS: FolderCounts = { total: 0, unread: 0, totalAll: 0 };

/**
 * 6 папок фиксированного порядка. Считаем одним проходом и по выбранному ящику,
 * и по всем сразу: разница total/totalAll — это письма, скрытые фильтром, и
 * интерфейс обязан их назвать, а не показывать пустую папку без объяснений.
 */
export async function listFolders(viewer: MailViewer, scope: MailScope): Promise<MailFolder[]> {
  const mailbox = await mailboxFor(viewer);
  const params: unknown[] = [mailbox.id];
  const cond = scopeCond(params, scope);
  const inScope = cond || 'TRUE';

  const folderRows = (await pool.query(
    `SELECT m.folder,
            COUNT(*) FILTER (WHERE ${inScope})::int AS total,
            COUNT(*) FILTER (WHERE ${inScope} AND NOT m.is_read)::int AS unread,
            COUNT(*)::int AS "totalAll"
       FROM email_messages m WHERE m.mailbox_id=$1 GROUP BY m.folder`,
    params
  )).rows as ({ folder: StoredFolder } & FolderCounts)[];
  const byFolder = new Map<StoredFolder, FolderCounts>();
  for (const r of folderRows) {
    byFolder.set(r.folder, { total: r.total, unread: r.unread, totalAll: r.totalAll });
  }

  // Виртуальная папка starred: is_starred AND folder<>'trash'.
  const starredParams: unknown[] = [mailbox.id];
  const starredCond = scopeCond(starredParams, scope);
  const starredInScope = starredCond || 'TRUE';
  const starredRow = (await pool.query(
    `SELECT COUNT(*) FILTER (WHERE ${starredInScope})::int AS total,
            COUNT(*) FILTER (WHERE ${starredInScope} AND NOT m.is_read)::int AS unread,
            COUNT(*)::int AS "totalAll"
       FROM email_messages m
      WHERE m.mailbox_id=$1 AND m.is_starred AND m.folder NOT IN ('trash', 'spam')`,
    starredParams
  )).rows[0] as FolderCounts;

  return FOLDER_ORDER.map((key): MailFolder => {
    const c = key === 'starred' ? starredRow : (byFolder.get(key as StoredFolder) ?? EMPTY_COUNTS);
    return {
      key, name: tr(FOLDER_NAMES[key]),
      unread: c.unread, total: c.total,
      totalAll: c.totalAll,
    };
  });
}

/**
 * Непрочитанные по полкам (категориям) внутри «Входящих» — счётчики рядом с
 * Клиенты/Переписка/Соцсети/Рассылки/Уведомления. Клиентская полка имеет
 * приоритет и исключает письмо из счётчика прежней категории.
 */
export async function categoryUnread(viewer: MailViewer, scope: MailScope): Promise<Record<string, number>> {
  const mailbox = await mailboxFor(viewer);
  const params: unknown[] = [mailbox.id];
  const cond = scopeCond(params, scope);
  const inScope = cond ? ` AND ${cond}` : '';
  const clientSql = clientCorrespondenceSql(await contactReaderOf(viewer),params);
  const rows = (await pool.query(
    `SELECT CASE WHEN ${clientSql} THEN 'clients' ELSE m.category END AS category,
            COUNT(*) FILTER (WHERE NOT m.is_read)::int AS unread
       FROM email_messages m
      WHERE m.mailbox_id=$1 AND m.folder='inbox'${inScope}
      GROUP BY 1`,
    params
  )).rows as { category: string | null; unread: number }[];
  const out: Record<string, number> = {};
  for (const r of rows) if (r.category != null) out[r.category] = r.unread;
  return out;
}

/**
 * Вложение письма для скачивания — только из ящика самого пользователя.
 * Возвращает null, если вложение не найдено или принадлежит чужому ящику.
 */
export async function attachmentForViewer(
  viewer: MailViewer, attachmentId: number,
): Promise<{ filename: string; mimeType: string | null; storageKey: string } | null> {
  const mailbox = await mailboxFor(viewer);
  const row = (await pool.query(
    `SELECT a.filename, a.mime_type AS "mimeType", a.storage_key AS "storageKey"
       FROM email_attachments a
       JOIN email_messages m ON m.id = a.message_id
      WHERE a.id = $1 AND m.mailbox_id = $2 AND a.storage_key IS NOT NULL`,
    [attachmentId, mailbox.id]
  )).rows[0] as { filename: string; mimeType: string | null; storageKey: string } | undefined;
  return row ?? null;
}

/** Счётчики одной строки переключателя ящиков. */
export interface MailAccountStat {
  id: number | null;     // null — псевдоящик «Без ящика» (внутренние/историческое)
  email: string | null;
  total: number;         // всего писем ящика (все папки)
  unread: number;        // непрочитанных во «Входящих»
}

/**
 * Счётчики для переключателя. `all` считается ОДНИМ запросом, а не суммой строк:
 * письмо, доставленное на два подключённых адреса, попадает в обе строки — и сумма
 * завышала бы общий счётчик.
 */
export interface MailAccountStats {
  all: { total: number; unread: number };
  boxes: MailAccountStat[];
  unassigned: MailAccountStat | null;  // null — таких писем нет
  /** Внутренний ящик самого сотрудника: его адрес показывается в шапке почты. */
  mailbox: { id: number; email: string };
}

/** Посчитать письма ящика пользователя по произвольному условию скоупа. */
async function countScope(mailboxId: number, scope: MailScope): Promise<{ total: number; unread: number }> {
  const params: unknown[] = [mailboxId];
  const cond = scopeCond(params, scope);
  const r = (await pool.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE NOT m.is_read AND m.folder='inbox')::int AS unread
       FROM email_messages m WHERE m.mailbox_id=$1${cond ? ` AND ${cond}` : ''}`,
    params
  )).rows[0] as { total: number; unread: number };
  return { total: r.total, unread: r.unread };
}

export async function accountStats(viewer: MailViewer): Promise<MailAccountStats> {
  const acc = await accountId();
  const mailbox = await mailboxFor(viewer);
  const rows = (await pool.query(
    `SELECT id, imap_user AS "imapUser" FROM email_imap_accounts
      WHERE account_id=$1 AND user_id=$2 ORDER BY id`,
    [acc, viewer.userId]
  )).rows as { id: number; imapUser: string }[];
  const emails = rows.map((b) => b.imapUser.toLowerCase());

  const boxes: MailAccountStat[] = [];
  for (const b of rows) {
    const c = await countScope(mailbox.id, { kind: 'box', id: Number(b.id), email: b.imapUser.toLowerCase() });
    boxes.push({ id: Number(b.id), email: b.imapUser, ...c });
  }

  const un = await countScope(mailbox.id, { kind: 'unassigned', emails });
  const all = await countScope(mailbox.id, { kind: 'all' });
  return {
    all,
    boxes,
    unassigned: un.total > 0 ? { id: null, email: null, ...un } : null,
    // Чей это ящик — вопрос, на который интерфейс не отвечал: человек без
    // подключённой внешней почты видел список писем и не понимал, чьи они.
    mailbox: { id: mailbox.id, email: mailbox.emailAddress },
  };
}

// ─── Список писем ─────────────────────────────────────────────────────────────

/** Пределы поискового запроса q: все слова учитываются без молчаливого отбрасывания (#640). */
export const MAIL_SEARCH_MAX_WORDS = 32;
export const MAIL_SEARCH_MAX_LEN = 1000;

/**
 * Разобрать поисковый запрос q на уникальные слова (без учёта регистра).
 * Слишком длинный запрос явно отклоняется ошибкой 400 вместо тихого усечения,
 * которое расширяет выборку (критично и для поиска, и для массовых действий).
 */
export function parseSearchWords(q?: string): string[] {
  const raw = q ?? '';
  if (raw.length > MAIL_SEARCH_MAX_LEN) {
    throw Object.assign(
      new Error(tr('Поисковый запрос слишком длинный: не больше {v0} символов', { v0: MAIL_SEARCH_MAX_LEN })),
      { status: 400 },
    );
  }
  const term = raw.trim();
  if (!term) return [];
  const seen = new Set<string>();
  const words: string[] = [];
  for (const w of term.split(/\s+/)) {
    if (!w) continue;
    const key = w.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    words.push(w);
  }
  if (words.length > MAIL_SEARCH_MAX_WORDS) {
    throw Object.assign(
      new Error(tr('В поисковом запросе не больше {v0} слов', { v0: MAIL_SEARCH_MAX_WORDS })),
      { status: 400 },
    );
  }
  return words;
}

/**
 * Построить условие выборки писем папки (starred — виртуальная) + поиск q.
 * params начинается с [mailbox.id]; функция дописывает в него параметры папки/поиска
 * и возвращает SQL-условие (без WHERE/AND перед ним вызывающий код подставляет сам).
 * Алиас письма всегда `m`.
 */
function buildFolderScope(
  params: unknown[], mailboxId: number, folder: MailFolderKey, q?: string, scope: MailScope = { kind: 'all' }
): string {
  params.push(mailboxId);
  const mailboxIdx = params.length;

  // Фильтр по подключённому ящику — тем же предикатом, что и счётчики папок,
  // иначе цифры в папках и содержимое списка разъезжаются.
  const cond = scopeCond(params, scope);
  const accountCond = cond ? ` AND ${cond}` : '';

  // Выбранная папка ограничивает и обычный список, и результаты поиска.
  // Иначе сохранённый/запаздывающий запрос показывал письма других папок
  // под заголовком «Спам», «Входящие» и т. д.
  let folderCond: string;
  if (folder === 'starred') {
    folderCond = `m.is_starred AND m.folder NOT IN ('trash', 'spam')`;
  } else {
    params.push(folder);
    folderCond = `m.folder = $${params.length}`;
  }

  let searchCond = '';
  const words = parseSearchWords(q);
  if (words.length > 0) {
    // Поиск по словам: каждое слово должно встретиться (AND) в любом из полей —
    // «директум контур» найдёт письмо, где одно слово в отправителе, другое в теме.
    // Спецсимволы ILIKE (%, _, \) экранируем, чтобы искались буквально.
    const conds: string[] = [];
    for (const w of words) {
      params.push(`%${w.replace(/([\\%_])/g, '\\$1')}%`);
      const idx = params.length;
      conds.push(`(m.subject ILIKE $${idx} OR m.body_text ILIKE $${idx}
                   OR m.from_email ILIKE $${idx} OR m.from_name ILIKE $${idx})`);
    }
    searchCond = ` AND ${conds.join(' AND ')}`;
  }

  return `m.mailbox_id = $${mailboxIdx} AND ${folderCond}${accountCond}${searchCond}`;
}

/**
 * Письма папки (starred — виртуальная) с опциональным поиском q — страница
 * до LIST_LIMIT; cursor — продолжение после уже показанной страницы.
 */
export async function listMessages(
  viewer: MailViewer, folder: MailFolderKey, q?: string, scope: MailScope = { kind: 'all' },
  filter: MailQueryFilter = EMPTY_FILTER, cursor: ListCursor | null = null
): Promise<MailMessage[]> {
  const mailbox = await mailboxFor(viewer);
  const params: unknown[] = [];
  const where = buildFolderScope(params, mailbox.id, folder, q, scope);
  const reader = await contactReaderOf(viewer);
  const clientSql = clientCorrespondenceSql(reader,params);
  const select = listMessageSelect(clientSql,visibleContactJoinSql(reader,params));

  // Плоский список — такой же полноправный режим, как переписки: без условий
  // фильтра он молча показывал бы всю папку под названием фильтра.
  const filterWhere = isEmptyFilter(filter) ? '' : ` AND ${messageWhereSql(params, filter, clientSql)}`;
  const after = cursor ? `WHERE ${afterCursorSql(params, cursor, 's.id', '::bigint')}` : '';

  // Признак клиента считается один раз — в выборке, для отметки «Клиент».
  // Порядок: закреплённые звездой, затем новые первыми.
  const rows = (await pool.query(
    `SELECT * FROM (
       SELECT l.*, l."isStarred" AS "pinned",
              date_trunc('milliseconds', COALESCE(l."sentAt", l."createdAt")) AS "lastAt"
         FROM (${select} WHERE ${where}${filterWhere}) l
     ) s
     ${after}
     ORDER BY s."pinned" DESC, s."lastAt" DESC, s.id DESC
     LIMIT ${LIST_LIMIT}`,
    params
  )).rows as MessageRow[];
  return rows.map(toMessage);
}

// ─── Одно письмо ──────────────────────────────────────────────────────────────

interface AttachmentRow {
  id: number;
  filename: string;
  mimeType: string | null;
  sizeBytes: number | null;
  contentId: string | null;
}

const ATTACHMENT_COLUMNS = `id, filename, mime_type AS "mimeType", size_bytes AS "sizeBytes",
            content_id AS "contentId"`;

/** Строка вложения → контракт (inline проставляет toDetail: нужно тело письма). */
function toAttachment(a: AttachmentRow): MailAttachment {
  const cid = (a.contentId ?? '').trim().replace(/^<|>$/g, '');
  return {
    id: Number(a.id),
    filename: a.filename,
    mimeType: a.mimeType ?? 'application/octet-stream',
    size: a.sizeBytes == null ? 0 : Number(a.sizeBytes),
    contentId: cid || null,
    inline: false,
  };
}

/** Загрузить вложения письма (метаданные) одним запросом. */
async function loadAttachments(messageId: number): Promise<MailAttachment[]> {
  const rows = (await pool.query(
    `SELECT ${ATTACHMENT_COLUMNS} FROM email_attachments WHERE message_id=$1 ORDER BY id`,
    [messageId]
  )).rows as AttachmentRow[];
  return rows.map(toAttachment);
}

/**
 * Встроенная картинка — та, на которую ссылается тело (cid:…). Её показывает
 * письмо, а в списке вложений она выглядела как приложенный файл: у писем с
 * логотипом в подписи «вложений» было больше, чем приложили (аудит 16.10.2026).
 * Картинка с Content-ID, на которую тело не ссылается, остаётся в списке —
 * иначе её не увидеть вовсе.
 */
export function markInline(attachments: MailAttachment[], bodyHtml: string | null): MailAttachment[] {
  const html = (bodyHtml ?? '').toLowerCase();
  return attachments.map((a) => ({
    ...a,
    inline: a.contentId != null && html.includes(`cid:${a.contentId.toLowerCase()}`),
  }));
}

/** Собрать MailMessageDetail из строки БД и уже загруженных вложений. */
function toDetail(row: MessageRow, attachments: MailAttachment[]): MailMessageDetail {
  const showBcc = row.direction === 'out'
    && (row.folder === 'drafts' || row.folder === 'sent' || row.folder === 'outbox');
  return {
    ...toMessage(row),
    bodyText: row.bodyText,
    bodyHtml: row.bodyHtml,
    cc: toAddresses(row.ccAddrs),
    bcc: showBcc ? toAddresses(row.bccAddrs) : [],
    attachments: markInline(attachments, row.bodyHtml),
    threadId: row.threadId,
    brand: isMailBrandKey(row.brand) ? row.brand : null,
    chat: chatParts(row.bodyText, row.bodyHtml, row.category),
    contactOrg: row.contactOrgId != null && row.contactOrgName != null
      ? { id: Number(row.contactOrgId), name: row.contactOrgName } : null,
  };
}

/** Полное письмо своего ящика, либо null (чужое/нет). */
export async function getMessage(viewer: MailViewer, id: number): Promise<MailMessageDetail | null> {
  const mailbox = await mailboxFor(viewer);
  const params: unknown[] = [id,mailbox.id];
  const row = (await pool.query(
    `${messageSelect(await contactReaderOf(viewer),params)} WHERE m.id = $1 AND m.mailbox_id = $2`,
    params
  )).rows[0] as MessageRow | undefined;
  if (!row) return null;

  const attachments = await loadAttachments(id);
  return toDetail(row, attachments);
}

// ─── Треды (цепочки переписки) ─────────────────────────────────────────────────

// Идентификатор группировки треда: настоящий thread_id, иначе синтетический по id.
function threadKeyOf(threadId: string | null, messageId: number): string {
  return threadId ?? `${SINGLE_THREAD_PREFIX}${messageId}`;
}

/**
 * Треды папки (как в Gmail/Outlook): письма группируются по thread_id; письма без
 * thread_id образуют тред из одного письма (threadId='single:'+id). По треду:
 * subject/last/preview/date — от последнего письма ветки; count/unread/starred/
 * hasAttachments/labelIds — агрегаты по письмам ветки В ЭТОЙ ПАПКЕ. Поиск q и скоуп
 * mailbox — как в listMessages. Закреплённые звездой первыми, затем по дате DESC. До 100 тредов.
 */
export async function listThreads(
  viewer: MailViewer, folder: MailFolderKey, q?: string, scope: MailScope = { kind: 'all' },
  filter: MailQueryFilter = EMPTY_FILTER, cursor: ListCursor | null = null
): Promise<MailThread[]> {
  const mailbox = await mailboxFor(viewer);

  // Шаг 1: находим КЛЮЧИ подходящих веток и сразу ограничиваем их число.
  // Тела писем здесь не читаются, поэтому запрос остаётся лёгким даже на ящике
  // в десятки тысяч писем — раньше в память забиралась вся папка целиком.
  const keyParams: unknown[] = [];
  const keyWhere = buildFolderScope(keyParams, mailbox.id, folder, q, scope);
  const reader = await contactReaderOf(viewer);
  const clientSql = clientCorrespondenceSql(reader,keyParams);
  const having = threadHavingSql(keyParams, filter, clientSql);

  const after = cursor
    ? `WHERE ${afterCursorSql(keyParams, cursor, 'g."threadKey" COLLATE "C"', '::text COLLATE "C"')}`
    : '';
  keyParams.push(THREAD_LIST_LIMIT);
  // Дата ветки — с точностью до миллисекунды, как её видит клиент: курсор
  // «Показать ещё» строится по дате последней показанной ветки.
  const keyRows = (await pool.query(
    `SELECT g.* FROM (
       SELECT COALESCE(m.thread_id, '${SINGLE_THREAD_PREFIX}' || m.id::text) AS "threadKey",
              date_trunc('milliseconds', MAX(COALESCE(m.sent_at, m.created_at))) AS "lastAt",
              BOOL_OR(${clientSql}) AS "isClient",
              BOOL_OR(m.is_starred) AS "pinned"
         FROM email_messages m
        WHERE ${keyWhere}
        GROUP BY 1
        ${having ? `HAVING ${having}` : ''}
     ) g
     ${after}
     ORDER BY g."pinned" DESC, g."lastAt" DESC, g."threadKey" COLLATE "C" DESC
     LIMIT $${keyParams.length}`,
    keyParams
  )).rows as { threadKey: string; isClient: boolean }[];

  if (keyRows.length === 0) return [];
  const keys = keyRows.map((r) => r.threadKey);
  const clientByKey = new Map(keyRows.map((r) => [r.threadKey, r.isClient]));

  // Шаг 2: письма отобранных веток — ЦЕЛИКОМ, включая те, что сами под условия
  // не подошли. Иначе у переписки «съехали» бы число писем и превью последнего.
  const params: unknown[] = [];
  const where = buildFolderScope(params, mailbox.id, folder, q, scope);
  // Признак клиента ветки уже посчитан на шаге 1 (M10), но контактные
  // ссылки на шаге 2 тоже ограничены правами того же сотрудника.
  const select = listMessageSelect('FALSE',visibleContactJoinSql(reader,params));
  params.push(keys);
  const rows = (await pool.query(
    `WITH scoped AS (
       ${select}
       WHERE ${where}
     )
     SELECT s.*,
            COALESCE(s."threadId", '${SINGLE_THREAD_PREFIX}' || s.id::text) AS "threadKey"
       FROM scoped s
      WHERE COALESCE(s."threadId", '${SINGLE_THREAD_PREFIX}' || s.id::text) = ANY($${params.length}::text[])
      ORDER BY "threadKey", COALESCE(s."sentAt", s."createdAt") ASC, s.id ASC`,
    params
  )).rows as (MessageRow & { threadKey: string })[];

  // Группируем в памяти, сохраняя хронологию писем внутри ветки.
  const byKey = new Map<string, (MessageRow & { threadKey: string })[]>();
  for (const r of rows) {
    const list = byKey.get(r.threadKey) ?? [];
    list.push(r);
    byKey.set(r.threadKey, list);
  }

  const threads: MailThread[] = [];
  for (const [threadKey, msgs] of byKey) {
    // msgs отсортированы по возрастанию даты — последнее письмо в хвосте.
    const last = msgs[msgs.length - 1];
    if (!last) continue;

    const labelSet = new Set<number>();
    let unread = 0;
    let starred = false;
    let hasAttachments = false;
    const messageIds: number[] = [];
    let contactId: number | null = null;
    let contactName: string | null = null;
    const boxes = new Set<string>();

    for (const m of msgs) {
      messageIds.push(Number(m.id));
      if (m.mailboxEmail) boxes.add(m.mailboxEmail);
      if (!m.isRead) unread += 1;
      if (m.isStarred) starred = true;
      if (m.hasAttachments) hasAttachments = true;
      for (const id of toLabelIds(m.labelIds)) labelSet.add(id);
      if (contactId == null && m.contactId != null) {
        contactId = Number(m.contactId);
        contactName = m.contactName ?? null;
      }
    }

    threads.push({
      threadId: threadKey,
      subject: last.subject,
      last: { name: last.fromName, email: last.fromEmail },
      date: isoOf(last.sentAt ?? last.createdAt),
      count: msgs.length,
      unread,
      starred,
      hasAttachments,
      isClient: clientByKey.get(threadKey) ?? false,
      preview: previewOf(last.bodyText),
      folder: last.folder,
      contactId,
      contactName,
      labelIds: [...labelSet].sort((a, b) => a - b),
      messageIds,
      // Показываем адрес, только когда вся ветка пришла на один ящик — иначе
      // подпись «ящик X» вводила бы в заблуждение.
      mailboxEmail: boxes.size === 1 ? [...boxes][0] ?? null : null,
    });
  }

  // Порядок шага 1 не переносится: закреплённая ветка остаётся первой и после
  // загрузки писем веток целиком. Звезда ветки на шаге 2 считается по тем же
  // письмам папки, что BOOL_OR(is_starred) на шаге 1.
  // Тот же порядок, что в SQL (ключ — побайтно): по последней ветке страницы
  // клиент строит курсор следующей.
  threads.sort((a, b) => Number(b.starred) - Number(a.starred)
    || (a.date === b.date ? 0 : a.date < b.date ? 1 : -1)
    || compareKeysDesc(a.threadId, b.threadId));
  return threads;
}

/**
 * Все письма ветки своего ящика в ХРОНОЛОГИЧЕСКОМ порядке (полные детали).
 * threadId='single:N' → одно письмо id=N; иначе — все письма с thread_id=threadId.
 * Скоуп mailbox. Пустой результат, если ничего своего не нашлось.
 */
export async function getThread(viewer: MailViewer, threadId: string): Promise<MailMessageDetail[]> {
  const mailbox = await mailboxFor(viewer);

  let where: string;
  const params: unknown[] = [mailbox.id];
  if (threadId.startsWith(SINGLE_THREAD_PREFIX)) {
    const singleId = Number(threadId.slice(SINGLE_THREAD_PREFIX.length));
    if (!Number.isInteger(singleId) || singleId <= 0) return [];
    params.push(singleId);
    where = `m.mailbox_id = $1 AND m.id = $2`;
  } else {
    params.push(threadId);
    where = `m.mailbox_id = $1 AND m.thread_id = $2`;
  }

  const rows = (await pool.query(
    `${messageSelect(await contactReaderOf(viewer),params)}
      WHERE ${where}
      ORDER BY COALESCE(m.sent_at, m.created_at) ASC, m.id ASC`,
    params
  )).rows as MessageRow[];
  if (rows.length === 0) return [];

  // Вложения одним запросом по всем письмам ветки, затем раскладываем по message_id.
  const ids = rows.map((r) => Number(r.id));
  const attachRows = (await pool.query(
    `SELECT message_id AS "messageId", ${ATTACHMENT_COLUMNS}
       FROM email_attachments WHERE message_id = ANY($1::bigint[]) ORDER BY message_id, id`,
    [ids]
  )).rows as (AttachmentRow & { messageId: number })[];

  const attachByMessage = new Map<number, MailAttachment[]>();
  for (const a of attachRows) {
    const key = Number(a.messageId);
    attachByMessage.set(key, [...(attachByMessage.get(key) ?? []), toAttachment(a)]);
  }

  return rows.map((row) => toDetail(row, attachByMessage.get(Number(row.id)) ?? []));
}

/**
 * Письма своего ящика по номерам, по времени (старые первыми), с вложениями —
 * для ленты «Люди» (people.ts). Чужие и несуществующие номера молча выпадают.
 */
export async function getMessagesByIds(viewer: MailViewer, ids: readonly number[]): Promise<MailMessageDetail[]> {
  if (!ids.length) return [];
  const mailbox = await mailboxFor(viewer);
  const params: unknown[] = [mailbox.id, [...ids]];
  const rows = (await pool.query(
    `${messageSelect(await contactReaderOf(viewer), params)}
      WHERE m.mailbox_id = $1 AND m.id = ANY($2::bigint[])
      ORDER BY COALESCE(m.sent_at, m.created_at) ASC, m.id ASC`,
    params
  )).rows as MessageRow[];
  if (rows.length === 0) return [];
  const attachRows = (await pool.query(
    `SELECT message_id AS "messageId", ${ATTACHMENT_COLUMNS}
       FROM email_attachments WHERE message_id = ANY($1::bigint[]) ORDER BY message_id, id`,
    [rows.map((r) => Number(r.id))]
  )).rows as (AttachmentRow & { messageId: number })[];
  const attachByMessage = new Map<number, MailAttachment[]>();
  for (const a of attachRows) {
    const key = Number(a.messageId);
    attachByMessage.set(key, [...(attachByMessage.get(key) ?? []), toAttachment(a)]);
  }
  return rows.map((row) => toDetail(row, attachByMessage.get(Number(row.id)) ?? []));
}

// ─── Отправка ─────────────────────────────────────────────────────────────────

/** Найти запись-контакт по совпадению email (data->>'email' ILIKE адрес из to). */
async function findContactByAddresses(
  c: pg.PoolClient, acc: number, addresses: MailAddress[]
): Promise<number | null> {
  for (const a of addresses) {
    const rows = (await c.query(
      `SELECT r.id FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.account_id = $1 AND ot.key IN ('contact','counterparty')
          AND r.deleted_at IS NULL AND ${contactEmailMatchSql('$2')}
        ORDER BY r.id LIMIT 2`,
      [acc, a.email]
    )).rows as {id:number}[];
    if (rows.length === 1) return Number(rows[0]!.id);
  }
  return null;
}

/**
 * Отправить письмо: folder='sent', direction='out', from=ящик пользователя.
 * to/cc парсятся (валидные email); пустой to → 400. thread_id берётся из
 * inReplyTo (его thread_id/message_id), иначе новый = message_id. Если draftId
 * задан и принадлежит ящику — обновляем эту строку вместо вставки.
 *
 * opts.hold — письмо написал человек: оно ждёт в «Исходящих» столько секунд,
 * сколько задано в его настройке «Задержка отправки», и его можно остановить
 * (stopSend). Письма, которые шлёт сама система (рассылка отчётов), не ждут.
 */
export async function sendMessage(
  viewer: MailViewer, input: MailSendInput, opts: { hold?: boolean } = {},
): Promise<MailMessage> {
  const acc = await accountId();
  const mailbox = await mailboxFor(viewer);
  const holdSeconds = opts.hold ? toSettings(mailbox).undoSendSeconds : 0;

  const toAddrs = parseAddressList(input.to);
  if (toAddrs.length === 0) {
    throw Object.assign(new Error('Не указан корректный адрес получателя'), { status: 400 });
  }
  const ccAddrs = parseAddressList(input.cc);
  const bccAddrs = parseAddressList(input.bcc);
  const bodyHtml = normalizeHtml(input.html);
  const bodyText = deriveBodyText(input.text, bodyHtml ?? undefined);

  // Проверяем настройку отправки сразу (понятная ошибка ещё в композере), но
  // САМУ отправку не делаем: письмо ставится в «Исходящие», шлёт фоновый воркер
  // с ретраями (sendQueuedMessage). Синхронная отправка вешала интерфейс до
  // таймаута SMTP — хостинг режет исходящие SMTP-порты.
  const ext = await senderFor(viewer, input.accountId ?? null);
  assertCanSend(ext);

  // Отправитель, каким его увидит получатель, и ящик, к которому относится письмо.
  // Без этого «Отправленные» показывали внутренний адрес и не привязывались к ящику.
  const fromName = ext ? (ext.fromName || mailbox.displayName) : mailbox.displayName;
  const fromEmail = ext ? ext.fromEmail : mailbox.emailAddress;
  const senderAccountId = ext ? ext.imapAccountId : null;
  const sourceAddress = ext ? ext.fromEmail : null;

  const id = await tx(async (c) => {
    // thread_id: наследуем от письма, на которое отвечаем (своего ящика);
    // для нового письма появится при отправке (по message_id).
    let threadId: string | null = null;
    let inReplyTo: number | null = null;
    if (input.inReplyTo != null) {
      const parent = (await c.query(
        `SELECT id, thread_id AS "threadId", message_id AS "messageId"
           FROM email_messages WHERE id=$1 AND mailbox_id=$2`,
        [input.inReplyTo, mailbox.id]
      )).rows[0] as { id: number; threadId: string | null; messageId: string | null } | undefined;
      if (parent) {
        inReplyTo = Number(parent.id);
        threadId = parent.threadId ?? parent.messageId ?? null;
      }
    }

    const contactId = await findContactByAddresses(c, acc, toAddrs);

    // Обновление черновика → отправленное, либо вставка нового письма.
    if (input.draftId != null) {
      const updated = (await c.query(
        `UPDATE email_messages
            SET folder='outbox', direction='out',
                from_name=$1, from_email=$2, to_addrs=$3::jsonb, cc_addrs=$4::jsonb,
                bcc_addrs=$5::jsonb, subject=$6, body_text=$7, body_html=$8, is_read=TRUE,
                thread_id=$9, in_reply_to=$10, contact_id=$11, sent_at=NULL,
                imap_account_id=$12, source_address=$13,
                send_error=NULL, send_attempts=0, send_claimed_at=NULL,
                next_send_at=now() + make_interval(secs => $17), brand=$16
          WHERE id=$14 AND mailbox_id=$15 AND folder='drafts' AND direction='out'
            AND send_claimed_at IS NULL AND sent_at IS NULL
          RETURNING id`,
        [fromName, fromEmail,
         JSON.stringify(toAddrs), JSON.stringify(ccAddrs), JSON.stringify(bccAddrs),
         input.subject, bodyText, bodyHtml, threadId, inReplyTo, contactId,
         senderAccountId, sourceAddress, input.draftId, mailbox.id, input.brand ?? null, holdSeconds]
      )).rows[0] as { id: number } | undefined;
      if (!updated) throw Object.assign(new Error('Черновик не найден или уже отправлен'), { status: 404 });
      // Вложения — в той же транзакции: воркер не должен успеть отправить письмо без них.
      if (input.recordId && input.recordAttachmentIds?.length) {
        await attachRecordFiles(c, input.recordId, Number(updated.id), input.recordAttachmentIds);
      }
      return Number(updated.id);
    }

    const inserted = (await c.query(
      `INSERT INTO email_messages
         (account_id, mailbox_id, folder, direction, from_name, from_email,
          to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, is_read,
          thread_id, in_reply_to, contact_id, imap_account_id, source_address, next_send_at, brand)
       VALUES ($1,$2,'outbox','out',$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10,TRUE,$11,$12,$13,$14,$15,
               now() + make_interval(secs => $17),$16)
       RETURNING id`,
      [acc, mailbox.id, fromName, fromEmail,
       JSON.stringify(toAddrs), JSON.stringify(ccAddrs), JSON.stringify(bccAddrs),
       input.subject, bodyText, bodyHtml, threadId, inReplyTo, contactId,
       senderAccountId, sourceAddress, input.brand ?? null, holdSeconds]
    )).rows[0] as { id: number };
    // Пересылка без сохранённого черновика: вложения исходного письма — сразу
    // в письмо очереди, иначе получатель получил бы «пересылку» без файлов.
    if (input.forwardOf != null) {
      await copyMessageAttachments(c, mailbox.id, input.forwardOf, Number(inserted.id), { withInline: false });
    }
    if (input.recordId && input.recordAttachmentIds?.length) {
      await attachRecordFiles(c, input.recordId, Number(inserted.id), input.recordAttachmentIds);
    }
    return Number(inserted.id);
  });

  // Письмо уже в очереди и уйдёт — сбой записи в ленту не повод звать человека
  // отправить ещё раз (вышел бы дубль клиенту). Пишем в журнал и идём дальше.
  if (input.recordId) {
    try {
      await linkSentToRecord(input.recordId, id, { subject: input.subject, text: bodyText, fromName, fromEmail });
    } catch (error) {
      logger.error({ err: error, recordId: input.recordId, messageId: id }, 'письмо не записано в ленту записи');
    }
  }

  const message = await getMessage(viewer, id);
  if (!message) throw Object.assign(new Error('Письмо не найдено после постановки в очередь'), { status: 500 });
  return message;
}

// ─── Фоновая отправка «Исходящих» ────────────────────────────────────────────

// Сама отправка живёт в outbox-send.ts; реэкспорт — для воркера и старых импортов.
export { DUE_OUTBOX_SQL, sendQueuedMessage } from './outbox-send.js';

/** Что сказать человеку, если остановить письмо уже нельзя. */
const STOP_REFUSALS: Record<Exclude<StopOutcome, 'stopped'>, { status: number; message: string }> = {
  sending: { status: 409, message: i18n('Письмо уже отправляется — остановить нельзя') },
  unconfirmed: { status: 409, message: i18n('Остановить уже нельзя. Подтверждения отправки пока нет. Если статус не меняется, проверьте доставку у провайдера.') },
  sent: { status: 409, message: i18n('Письмо уже отправлено — остановить нельзя') },
  gone: { status: 409, message: i18n('Письма уже нет в «Исходящих»') },
  missing: { status: 404, message: i18n('Письмо не найдено') },
};

/**
 * «Остановить»: письмо из «Исходящих» обратно в «Черновики», пока отправка его
 * не забрала. Отказ называет причину: «уже отправляется» честнее молчаливого
 * «остановлено» у письма, которое получатель всё равно получит.
 */
export async function stopSend(viewer: MailViewer, id: number): Promise<{ ok: true }> {
  const mailbox = await mailboxFor(viewer);
  const outcome = await stopQueued(pool, mailbox.id, id);
  if (outcome === 'stopped') return { ok: true };
  const refusal = STOP_REFUSALS[outcome];
  throw Object.assign(new Error(tr(refusal.message)), { status: refusal.status });
}

/**
 * «Отправить сейчас»: ручной перезапуск письма из «Исходящих» — сбрасывает
 * таймер ретраев (в т.ч. у писем, исчерпавших попытки) и задержку отправки.
 * Фактическая отправка — фоновым воркером в ближайший тик (до ~5 секунд).
 */
export async function retrySend(viewer: MailViewer, id: number): Promise<{ ok: true }> {
  const mailbox = await mailboxFor(viewer);
  const res = await pool.query(
    `UPDATE email_messages
        SET next_send_at = now(), send_error = NULL
      WHERE id = $1 AND mailbox_id = $2 AND folder = 'outbox'
        AND (send_claimed_at IS NULL OR next_send_at IS NOT NULL)`,
    [id, mailbox.id]
  );
  if (!res.rowCount) {
    const claimed = await pool.query(
      "SELECT 1 FROM email_messages WHERE id=$1 AND mailbox_id=$2 AND folder='outbox' AND send_claimed_at IS NOT NULL",
      [id, mailbox.id]);
    if (claimed.rowCount) throw Object.assign(new Error('Письмо уже передано на отправку. Перед повтором проверьте доставку.'), { status: 409 });
    throw Object.assign(new Error('Письмо не найдено в «Исходящих»'), { status: 404 });
  }
  return { ok: true };
}

// ─── Черновик ─────────────────────────────────────────────────────────────────

/**
 * Черновик уже ушёл в «Исходящие» или «Отправленные» — сохранять его снова нельзя.
 *
 * Было (жучок №194): окно письма, закрываясь после отправки, ещё раз сохраняло
 * черновик; строки в «Черновиках» уже не было, и сохранение заводило новую —
 * в папке оставалась копия отправленного письма без текста и вложений.
 * Удалённый черновик (его нет вовсе или он в корзине) по-прежнему заводится
 * заново: набранное в открытом окне терять нельзя.
 */
async function assertDraftNotSent(c: pg.PoolClient, draftId: number, mailboxId: number): Promise<void> {
  const row = (await c.query(
    `SELECT folder FROM email_messages WHERE id=$1 AND mailbox_id=$2`, [draftId, mailboxId]
  )).rows[0] as { folder: StoredFolder } | undefined;
  if (row && (row.folder === 'outbox' || row.folder === 'sent')) {
    throw Object.assign(new Error('Письмо уже отправлено — черновик больше не сохраняется'), { status: 409 });
  }
}

/** Upsert черновика (folder='drafts', direction='out', is_read=true). */
export async function saveDraft(viewer: MailViewer, input: MailSendInput): Promise<MailMessage> {
  const acc = await accountId();
  const mailbox = await mailboxFor(viewer);
  const toAddrs = parseAddressList(input.to);
  const ccAddrs = parseAddressList(input.cc);
  const bccAddrs = parseAddressList(input.bcc);
  const bodyHtml = normalizeHtml(input.html);
  const bodyText = deriveBodyText(input.text, bodyHtml ?? undefined);

  // Черновик принадлежит тому же ящику, из которого письмо уйдёт при отправке,
  // иначе он «пропадал» бы из папки «Черновики» при выборе ящика.
  const ext = await senderFor(viewer, input.accountId ?? null);
  const fromName = ext ? (ext.fromName || mailbox.displayName) : mailbox.displayName;
  const fromEmail = ext ? ext.fromEmail : mailbox.emailAddress;
  const senderAccountId = ext ? ext.imapAccountId : null;
  const sourceAddress = ext ? ext.fromEmail : null;

  const id = await tx(async (c) => {
    if (input.draftId != null) {
      const updated = (await c.query(
        `UPDATE email_messages
            SET from_name=$1, from_email=$2, to_addrs=$3::jsonb, cc_addrs=$4::jsonb,
                bcc_addrs=$5::jsonb, subject=$6, body_text=$7, body_html=$8, in_reply_to=$9,
                imap_account_id=$10, source_address=$11, brand=$14
          WHERE id=$12 AND mailbox_id=$13 AND folder='drafts' AND send_claimed_at IS NULL AND sent_at IS NULL
          RETURNING id`,
        [fromName, fromEmail,
         JSON.stringify(toAddrs), JSON.stringify(ccAddrs), JSON.stringify(bccAddrs),
         input.subject, bodyText, bodyHtml, input.inReplyTo ?? null,
         senderAccountId, sourceAddress, input.draftId, mailbox.id, input.brand ?? null]
      )).rows[0] as { id: number } | undefined;
      if (updated) return Number(updated.id);
      await assertDraftNotSent(c, input.draftId, mailbox.id);
    }
    const inserted = (await c.query(
      `INSERT INTO email_messages
         (account_id, mailbox_id, folder, direction, from_name, from_email,
          to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, is_read, in_reply_to,
          imap_account_id, source_address, brand)
       VALUES ($1,$2,'drafts','out',$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10,TRUE,$11,$12,$13,$14)
       RETURNING id`,
      [acc, mailbox.id, fromName, fromEmail,
       JSON.stringify(toAddrs), JSON.stringify(ccAddrs), JSON.stringify(bccAddrs),
       input.subject, bodyText, bodyHtml, input.inReplyTo ?? null, senderAccountId, sourceAddress,
       input.brand ?? null]
    )).rows[0] as { id: number };
    // Черновик пересылки появляется один раз — тогда же к нему переходят
    // вложения исходного письма. Дальше человек волен их убрать: повторное
    // сохранение их не вернёт.
    if (input.forwardOf != null) {
      await copyMessageAttachments(c, mailbox.id, input.forwardOf, Number(inserted.id));
    }
    return Number(inserted.id);
  });

  const message = await getMessage(viewer, id);
  if (!message) throw Object.assign(new Error('Черновик не найден после сохранения'), { status: 500 });
  return message;
}

// ─── Мутации состояния ────────────────────────────────────────────────────────

/** Пометить прочитанным/непрочитанным (скоуп по ящику). */
export async function markRead(viewer: MailViewer, id: number, read: boolean): Promise<{ ok: true }> {
  const mailbox = await mailboxFor(viewer);
  await pool.query(
    `UPDATE email_messages SET is_read=$1 WHERE id=$2 AND mailbox_id=$3`,
    [read, id, mailbox.id]
  );
  return { ok: true };
}

/** Поставить/снять отметку «помечено». */
export async function setStar(viewer: MailViewer, id: number, starred: boolean): Promise<{ ok: true }> {
  const mailbox = await mailboxFor(viewer);
  await pool.query(
    `UPDATE email_messages SET is_starred=$1 WHERE id=$2 AND mailbox_id=$3`,
    [starred, id, mailbox.id]
  );
  return { ok: true };
}

/**
 * Пометить прочитанными ВСЕ письма папки (в т.ч. за пределами сотни,
 * которую показывает список): счётчик папки считает всю папку, а массовые
 * действия из списка доставали только загруженные переписки — «хвост»
 * непрочитанных было не достать (реальный случай: 15 старых писем).
 */
export async function markFolderRead(
  viewer: MailViewer, folder: MailFolderKey, scope: MailScope
): Promise<{ updated: number }> {
  const mailbox = await mailboxFor(viewer);
  const params: unknown[] = [mailbox.id];
  const cond = scopeCond(params, scope);
  let folderCond: string;
  if (folder === 'starred') {
    folderCond = `m.is_starred AND m.folder NOT IN ('trash', 'spam')`;
  } else {
    params.push(folder);
    folderCond = `m.folder = $${params.length}`;
  }
  const res = await pool.query(
    `UPDATE email_messages AS m SET is_read = TRUE
      WHERE m.mailbox_id = $1 AND NOT m.is_read AND ${folderCond}${cond ? ` AND ${cond}` : ''}`,
    params
  );
  return { updated: res.rowCount ?? 0 };
}

/** Переместить письмо в папку (реальная папка; 'starred' назначением запрещён). */
export async function moveTo(viewer: MailViewer, id: number, folder: MailFolderKey): Promise<{ ok: true }> {
  return batchAction(viewer, [id], 'move', folder);
}

/** Удалить: из корзины — окончательно, иначе → в корзину. */
export async function removeMessage(viewer: MailViewer, id: number): Promise<{ ok: true }> {
  return batchAction(viewer, [id], 'trash');
}

/** Блокируем всю выборку по порядку до смены папки, в том числе при массовых действиях.
 * После передачи транспорту только воркер вправе менять папку до подтверждения доставки. */
async function lockMovable(
  client: pg.PoolClient, mailbox: number, ids: number[], target: MailFolderKey,
): Promise<number[]> {
  const { rows } = await client.query<{ id: number; claimed: boolean; can_draft: boolean }>(
    `SELECT id, send_claimed_at IS NOT NULL AS claimed,
            direction='out' AND sent_at IS NULL AND folder NOT IN ('sent','outbox') AS can_draft
       FROM email_messages WHERE mailbox_id=$1 AND id=ANY($2::bigint[]) ORDER BY id FOR UPDATE`,
    [mailbox, ids]
  );
  if (rows.some(row => row.claimed || (target === 'drafts' && !row.can_draft))) {
    throw Object.assign(new Error('Проверьте статус доставки. Перемещение письма недоступно.'), { status: 409 });
  }
  return rows.map(row => row.id);
}

// ─── Настройки ящика ──────────────────────────────────────────────────────────

/**
 * Дефолты глубоких настроек ящика (как Gmail/Outlook). Используются для нового ящика,
 * для подстановки отсутствующих/битых значений из JSONB и как база мёржа PUT-патча.
 */
export const DEFAULT_MAIL_SETTINGS: MailSettingsInput = {
  displayName: '',
  signature: '',
  density: 'comfortable',
  readingPane: 'right',
  threadView: true,
  markReadOnOpen: true,
  defaultSort: 'date_desc',
  previewLines: 2,
  // Решение владельца 19.11.2026: письмо ждёт в «Исходящих» 30 с, его успевают остановить.
  undoSendSeconds: 30,
  quoteOnReply: true,
  sendShortcut: 'mod_enter',
  requestReadReceipt: false,
  autoReplyEnabled: false,
  autoReplyFrom: null,
  autoReplyTo: null,
  autoReplySubject: '',
  autoReplyText: '',
  notifyNewMail: true,
  onlyConversations: false,
  defaultBrand: null,
};

// ── Безопасные коэрсеры значений настроек (неизвестное/битое → дефолт) ──────────

/** Значение из набора (enum) или дефолт. */
function coerceEnum<T extends string>(
  value: unknown, allowed: readonly T[], fallback: T
): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/** Оформление письма: ключ бренда, null (без оформления) или дефолт. */
function coerceBrand(value: unknown, fallback: MailBrandKey | null): MailBrandKey | null {
  if (value === null) return null;
  return isMailBrandKey(value) ? value : fallback;
}

/** Булево или дефолт. */
function coerceBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Целое previewLines в диапазоне 1..3 или дефолт. */
function coercePreviewLines(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const n = Math.round(value);
  if (n < PREVIEW_LINES_MIN || n > PREVIEW_LINES_MAX) return fallback;
  return n;
}

/**
 * undoSendSeconds: целое из набора пресетов (0/5/10/20/30) принимается как есть;
 * иначе clamp в 0..60 (Math.round). Не число/NaN → дефолт.
 */
function coerceUndoSend(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const n = Math.round(value);
  if (UNDO_SEND_PRESETS.includes(n)) return n;
  if (n < 0) return 0;
  if (n > UNDO_SEND_MAX) return UNDO_SEND_MAX;
  return n;
}

/** Строка, обрезанная по лимиту, или дефолт (для null-полей пустую строку → null отдельно). */
function coerceString(value: unknown, fallback: string, maxLen: number): string {
  if (typeof value !== 'string') return fallback;
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

/**
 * Граница периода автоответа: дата 'ГГГГ-ММ-ДД' либо null (без границы).
 * Было: проверялась как e-mail — дата из формы никогда не сохранялась, и
 * «с … по …» молча превращалось в «без ограничения по датам».
 */
function coerceNullableDate(value: unknown, fallback: string | null): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed) || Number.isNaN(Date.parse(trimmed))) return fallback;
  return trimmed;
}

/** displayName: trim + лимит; пустой → ''. */
function coerceDisplayName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > DISPLAY_NAME_MAX_LEN ? trimmed.slice(0, DISPLAY_NAME_MAX_LEN) : trimmed;
}

/**
 * Привести «сырой» источник (JSONB из БД ИЛИ патч PUT) к валидным MailSettingsInput,
 * подставляя base для отсутствующих/битых полей. base = дефолты (для чтения JSONB)
 * либо текущие настройки (для мёржа патча). raw — Record (иначе берём base целиком).
 */
function normalizeSettings(raw: unknown, base: MailSettingsInput): MailSettingsInput {
  const src: Record<string, unknown> =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(src, key);

  return {
    displayName: has('displayName') ? coerceDisplayName(src.displayName, base.displayName) : base.displayName,
    signature: has('signature') ? coerceString(src.signature, base.signature, SIGNATURE_MAX_LEN) : base.signature,
    density: has('density') ? coerceEnum(src.density, MAIL_DENSITIES, base.density) : base.density,
    readingPane: has('readingPane') ? coerceEnum(src.readingPane, MAIL_READING_PANES, base.readingPane) : base.readingPane,
    threadView: has('threadView') ? coerceBool(src.threadView, base.threadView) : base.threadView,
    markReadOnOpen: has('markReadOnOpen') ? coerceBool(src.markReadOnOpen, base.markReadOnOpen) : base.markReadOnOpen,
    defaultSort: has('defaultSort') ? coerceEnum(src.defaultSort, MAIL_DEFAULT_SORTS, base.defaultSort) : base.defaultSort,
    previewLines: has('previewLines') ? coercePreviewLines(src.previewLines, base.previewLines) : base.previewLines,
    undoSendSeconds: has('undoSendSeconds') ? coerceUndoSend(src.undoSendSeconds, base.undoSendSeconds) : base.undoSendSeconds,
    quoteOnReply: has('quoteOnReply') ? coerceBool(src.quoteOnReply, base.quoteOnReply) : base.quoteOnReply,
    sendShortcut: has('sendShortcut') ? coerceEnum(src.sendShortcut, MAIL_SEND_SHORTCUTS, base.sendShortcut) : base.sendShortcut,
    requestReadReceipt: has('requestReadReceipt') ? coerceBool(src.requestReadReceipt, base.requestReadReceipt) : base.requestReadReceipt,
    autoReplyEnabled: has('autoReplyEnabled') ? coerceBool(src.autoReplyEnabled, base.autoReplyEnabled) : base.autoReplyEnabled,
    autoReplyFrom: has('autoReplyFrom') ? coerceNullableDate(src.autoReplyFrom, base.autoReplyFrom) : base.autoReplyFrom,
    autoReplyTo: has('autoReplyTo') ? coerceNullableDate(src.autoReplyTo, base.autoReplyTo) : base.autoReplyTo,
    autoReplySubject: has('autoReplySubject') ? coerceString(src.autoReplySubject, base.autoReplySubject, AUTO_REPLY_SUBJECT_MAX_LEN) : base.autoReplySubject,
    autoReplyText: has('autoReplyText') ? coerceString(src.autoReplyText, base.autoReplyText, AUTO_REPLY_TEXT_MAX_LEN) : base.autoReplyText,
    notifyNewMail: has('notifyNewMail') ? coerceBool(src.notifyNewMail, base.notifyNewMail) : base.notifyNewMail,
    onlyConversations: has('onlyConversations') ? coerceBool(src.onlyConversations, base.onlyConversations) : base.onlyConversations,
    defaultBrand: has('defaultBrand') ? coerceBrand(src.defaultBrand, base.defaultBrand) : base.defaultBrand,
  };
}

/**
 * Привести ящик к публичным настройкам. displayName/signature берём из колонок
 * (источник правды), остальное — из JSONB settings, смёрженного поверх дефолтов.
 */
function toSettings(mailbox: Mailbox): MailSettings {
  const fromJson = normalizeSettings(mailbox.settings, DEFAULT_MAIL_SETTINGS);
  return {
    ...fromJson,
    email: mailbox.emailAddress,
    displayName: mailbox.displayName ?? '',
    signature: mailbox.signature ?? '',
  };
}

/** Прочитать настройки почтового ящика пользователя (полный объект с дефолтами). */
export async function getMailSettings(viewer: MailViewer): Promise<MailSettings> {
  const mailbox = await mailboxFor(viewer);
  return toSettings(mailbox);
}

// JSONB-поля настроек (всё, кроме displayName/signature — они в колонках).
const JSONB_SETTINGS_KEYS: readonly (keyof MailSettingsInput)[] = [
  'density', 'readingPane', 'threadView', 'markReadOnOpen', 'defaultSort',
  'previewLines', 'undoSendSeconds', 'quoteOnReply', 'sendShortcut',
  'requestReadReceipt', 'autoReplyEnabled', 'autoReplyFrom', 'autoReplyTo',
  'autoReplySubject', 'autoReplyText', 'notifyNewMail', 'onlyConversations', 'defaultBrand',
];

/**
 * Сохранить настройки ящика (частичный патч мёржится с текущими). Адрес не меняется.
 * displayName/signature пишутся в колонки (displayName пустой → NULL), ОСТАЛЬНОЕ —
 * в JSONB settings (читаем текущий, накладываем патч, валидируем, пишем целиком).
 * Возвращает полный getMailSettings после сохранения.
 */
export async function saveMailSettings(
  viewer: MailViewer, patch: MailSettingsPatch
): Promise<MailSettings> {
  if (patch.signature !== undefined) assertMailImageFormats(patch.signature);
  const mailbox = await mailboxFor(viewer);

  // Текущее состояние (валидное) — база для мёржа патча.
  const current = toSettings(mailbox);
  const { email: _omitEmail, ...currentEditable } = current;
  const merged = normalizeSettings(patch, currentEditable);

  // Колонки: displayName (пустой → NULL), signature.
  const displayNameValue = merged.displayName.length > 0 ? merged.displayName : null;

  // JSONB: только настройки вне колонок.
  const jsonbSettings: Record<string, unknown> = {};
  for (const key of JSONB_SETTINGS_KEYS) {
    jsonbSettings[key] = merged[key];
  }

  const updated = (await pool.query(
    `UPDATE email_mailboxes SET display_name=$1, signature=$2, settings=$3::jsonb
      WHERE id=$4
      RETURNING id, email_address AS "emailAddress", display_name AS "displayName",
                COALESCE(signature, '') AS signature, COALESCE(settings, '{}'::jsonb) AS settings`,
    [displayNameValue, merged.signature, JSON.stringify(jsonbSettings), mailbox.id]
  )).rows[0] as Mailbox;
  return toSettings(updated);
}

// ─── Массовые действия ──────────────────────────────────────────────────────────

/**
 * Применить массовое действие к письмам своего ящика (как в Gmail/Outlook).
 * ids фильтруются по mailbox (чужие — игнорируются). action:
 * read/unread → is_read; star/unstar → is_starred; archive/trash/move → folder
 * (move требует валидной реальной папки folder, не 'starred'). Параметризовано
 * (ids через ANY($)). Пустой ids → no-op.
 */
export async function batchAction(
  viewer: MailViewer, ids: number[], action: MailBatchAction, folder?: MailFolderKey
): Promise<{ ok: true }> {
  const cleanIds = [...new Set(ids.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0))];
  if (cleanIds.length === 0) return { ok: true };

  const mailbox = await mailboxFor(viewer);

  let setClause: string;
  const params: unknown[] = [];

  switch (action) {
    case 'read':
      setClause = 'is_read = TRUE';
      break;
    case 'unread':
      setClause = 'is_read = FALSE';
      break;
    case 'star':
      setClause = 'is_starred = TRUE';
      break;
    case 'unstar':
      setClause = 'is_starred = FALSE';
      break;
    case 'archive':
      setClause = `folder = 'archive'`;
      break;
    case 'trash': {
      // Те же правила, что и у одиночного removeMessage: из корзины — удаляем
      // окончательно, из остальных папок — переносим в корзину. Раньше здесь
      // безусловно ставилась папка 'trash', поэтому массовое удаление ИЗ
      // корзины было no-op: письма «удалялись» сами в себя и оставались.
      //
      // Два запроса в одной транзакции: между DELETE и UPDATE набор не должен
      // разъехаться (иначе письмо, перенесённое в корзину параллельным
      // действием, попало бы под оба).
      await tx(async (client) => {
        const locked = await lockMovable(client, mailbox.id, cleanIds, 'trash');
        await client.query(
          `DELETE FROM email_messages
            WHERE id = ANY($1::bigint[]) AND mailbox_id = $2 AND folder = 'trash'`,
          [locked, mailbox.id]
        );
        await client.query(
          `UPDATE email_messages SET folder = 'trash'
            WHERE id = ANY($1::bigint[]) AND mailbox_id = $2 AND folder <> 'trash'`,
          [locked, mailbox.id]
        );
      });
      return { ok: true };
    }
    case 'move': {
      if (folder == null || folder === 'outbox' || !STORED_FOLDERS.includes(folder as StoredFolder)) {
        throw Object.assign(new Error('Недопустимая папка назначения'), { status: 400 });
      }
      params.push(folder);
      setClause = `folder = $${params.length}`;
      break;
    }
    default: {
      // Исчерпывающая проверка union'а на этапе компиляции.
      const _exhaustive: never = action;
      throw Object.assign(new Error(tr('Недопустимое действие: {v0}', { v0: String(_exhaustive) })), { status: 400 });
    }
  }

  params.push(cleanIds);
  const idsIdx = params.length;
  params.push(mailbox.id);
  const mailboxIdx = params.length;

  const sql = `UPDATE email_messages SET ${setClause}
      WHERE id = ANY($${idsIdx}::bigint[]) AND mailbox_id = $${mailboxIdx}`;
  if (action === 'archive' || action === 'move') {
    const target = action === 'archive' ? 'archive' : folder;
    if (!target) throw Object.assign(new Error('Не указана папка'), { status: 400 });
    await tx(async (client) => {
      params[idsIdx - 1] = await lockMovable(client, mailbox.id, cleanIds, target);
      await client.query(sql, params);
    });
  } else {
    await pool.query(sql, params);
  }
  return { ok: true };
}

// ─── Метки/ярлыки ───────────────────────────────────────────────────────────────

interface LabelRow {
  id: number;
  name: string;
  color: string;
}

/** Маппинг строки метки в публичный MailLabel. */
function toLabel(row: LabelRow): MailLabel {
  return { id: Number(row.id), name: row.name, color: row.color };
}

/** Нормализовать цвет метки: валидный hex (#rrggbb) или дефолт. */
function normalizeColor(color: string | undefined): string {
  if (color == null) return DEFAULT_LABEL_COLOR;
  const trimmed = color.trim();
  return COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : DEFAULT_LABEL_COLOR;
}

/** Нормализовать имя метки: trim + лимит длины. */
function normalizeLabelName(name: string): string {
  const trimmed = name.trim();
  return trimmed.length > LABEL_NAME_MAX_LEN ? trimmed.slice(0, LABEL_NAME_MAX_LEN) : trimmed;
}

/** Метки пользователя (скоуп account+user), по имени. */
export async function listLabels(viewer: MailViewer): Promise<MailLabel[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT id, name, color FROM email_labels
      WHERE account_id=$1 AND user_id=$2
      ORDER BY name, id`,
    [acc, viewer.userId]
  )).rows as LabelRow[];
  return rows.map(toLabel);
}

/** Создать метку (скоуп account+user). Пустое имя → 400. */
export async function createLabel(
  viewer: MailViewer, name: string, color?: string
): Promise<MailLabel> {
  const acc = await accountId();
  const cleanName = normalizeLabelName(name);
  if (cleanName.length === 0) {
    throw Object.assign(new Error('Не указано имя метки'), { status: 400 });
  }
  const cleanColor = normalizeColor(color);
  const row = (await pool.query(
    `INSERT INTO email_labels (account_id, user_id, name, color)
     VALUES ($1,$2,$3,$4)
     RETURNING id, name, color`,
    [acc, viewer.userId, cleanName, cleanColor]
  )).rows[0] as LabelRow;
  return toLabel(row);
}

/** Обновить метку (имя/цвет) своего скоупа. Чужая/нет → 404. */
export async function updateLabel(
  viewer: MailViewer, id: number, patch: MailLabelPatch
): Promise<MailLabel> {
  const acc = await accountId();

  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.name !== undefined) {
    const cleanName = normalizeLabelName(patch.name);
    if (cleanName.length === 0) {
      throw Object.assign(new Error('Не указано имя метки'), { status: 400 });
    }
    params.push(cleanName);
    sets.push(`name = $${params.length}`);
  }
  if (patch.color !== undefined) {
    params.push(normalizeColor(patch.color));
    sets.push(`color = $${params.length}`);
  }
  if (sets.length === 0) {
    throw Object.assign(new Error('Нет полей для обновления'), { status: 400 });
  }

  params.push(id);
  const idIdx = params.length;
  params.push(acc);
  const accIdx = params.length;
  params.push(viewer.userId);
  const userIdx = params.length;

  const row = (await pool.query(
    `UPDATE email_labels SET ${sets.join(', ')}
      WHERE id=$${idIdx} AND account_id=$${accIdx} AND user_id=$${userIdx}
      RETURNING id, name, color`,
    params
  )).rows[0] as LabelRow | undefined;
  if (!row) throw Object.assign(new Error('Метка не найдена'), { status: 404 });
  return toLabel(row);
}

/** Удалить метку своего скоупа (назначения снимаются каскадом). */
export async function deleteLabel(viewer: MailViewer, id: number): Promise<{ ok: true }> {
  const acc = await accountId();
  await pool.query(
    `DELETE FROM email_labels WHERE id=$1 AND account_id=$2 AND user_id=$3`,
    [id, acc, viewer.userId]
  );
  return { ok: true };
}

/**
 * Назначить/снять метку письму. on=true → INSERT ON CONFLICT DO NOTHING,
 * on=false → DELETE. И письмо, и метка должны принадлежать пользователю
 * (письмо — по mailbox, метка — по account+user), иначе 404.
 */
export async function assignLabel(
  viewer: MailViewer, messageId: number, labelId: number, on: boolean
): Promise<{ ok: true }> {
  const acc = await accountId();
  const mailbox = await mailboxFor(viewer);

  // Письмо своего ящика?
  const msg = (await pool.query(
    `SELECT 1 FROM email_messages WHERE id=$1 AND mailbox_id=$2`,
    [messageId, mailbox.id]
  )).rows[0] as { '?column?': number } | undefined;
  if (!msg) throw Object.assign(new Error('Письмо не найдено'), { status: 404 });

  // Метка своего скоупа?
  const label = (await pool.query(
    `SELECT 1 FROM email_labels WHERE id=$1 AND account_id=$2 AND user_id=$3`,
    [labelId, acc, viewer.userId]
  )).rows[0] as { '?column?': number } | undefined;
  if (!label) throw Object.assign(new Error('Метка не найдена'), { status: 404 });

  if (on) {
    await pool.query(
      `INSERT INTO email_message_labels (message_id, label_id)
       VALUES ($1,$2) ON CONFLICT (message_id, label_id) DO NOTHING`,
      [messageId, labelId]
    );
  } else {
    await pool.query(
      `DELETE FROM email_message_labels WHERE message_id=$1 AND label_id=$2`,
      [messageId, labelId]
    );
  }
  return { ok: true };
}

// ─── Автодополнение адресов ───────────────────────────────────────────────────

/**
 * Подсказки адресов при наборе получателя (как в Gmail/Outlook). Источники,
 * объединённые DISTINCT:
 *   (а) адреса прошлых писем ящика — from (name/email) и развёрнутые to-адреса;
 *   (б) записи-контакты аккаунта (object_types.key='contact') с data->>'email'.
 * Фильтр q (ILIKE по email и name), лимит ~8. Параметризовано. Пустой q → [].
 */
export async function suggestContacts(
  viewer: MailViewer, q: string
): Promise<MailContactSuggestion[]> {
  const term = q.trim();
  if (term.length === 0) return [];

  const acc = await accountId();
  const mailbox = await mailboxFor(viewer);
  const like = `%${term}%`;
  // Контакты — только живые и только те, что человек видит в справочнике.
  // Было (аудит 16.10.2026, L4): подсказка выдавала адреса удалённых
  // контактов и карточек, закрытых от него правами.
  const params: unknown[] = [mailbox.id, acc, like];
  const readScope = recordReadScopeSql({ userId: viewer.userId, role: viewer.role as Role, isStaff: true }, params);

  const rows = (await pool.query(
    `WITH candidates AS (
       -- (а1) отправители прошлых писем ящика
       SELECT m.from_name AS name, m.from_email AS email
         FROM email_messages m
        WHERE m.mailbox_id = $1 AND m.from_email IS NOT NULL AND m.from_email <> ''
       UNION ALL
       -- (а2) получатели прошлых писем ящика (разворачиваем JSONB-массив to_addrs)
       SELECT NULLIF(t->>'name', '') AS name, t->>'email' AS email
         FROM email_messages m
         CROSS JOIN LATERAL jsonb_array_elements(m.to_addrs) AS t
        WHERE m.mailbox_id = $1 AND COALESCE(t->>'email', '') <> ''
       UNION ALL
       -- (б) записи-контакты аккаунта с email
       SELECT r.title AS name, r.data->>'email' AS email
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.account_id = $2 AND ot.key IN ('contact','counterparty')
          AND r.deleted_at IS NULL
          AND COALESCE(r.data->>'email', '') <> ''
          -- Скрытый от роли адрес контакта в подсказки не идёт (права на поля).
          ${viewer.role === 'member' ? `AND NOT ${hiddenFieldForMemberSql('r.object_type_id', "'email'")}` : ''}
          -- Сначала совпадение по строке, потом права: проверка видимости
          -- дорогая, и считать её для всех 7 тысяч контактов незачем.
          AND (r.data->>'email' ILIKE $3 OR r.title ILIKE $3)
          ${readScope}
     ),
     filtered AS (
       SELECT DISTINCT ON (lower(email)) name, email
         FROM candidates
        WHERE email ILIKE $3 OR COALESCE(name, '') ILIKE $3
        ORDER BY lower(email), name NULLS LAST
     )
     SELECT name, email FROM filtered
      ORDER BY name NULLS LAST, email
      LIMIT ${SUGGEST_LIMIT}`,
    params
  )).rows as { name: string | null; email: string }[];

  return rows.map((r): MailContactSuggestion => ({
    name: r.name && r.name.trim().length > 0 ? r.name : null,
    email: r.email,
  }));
}
