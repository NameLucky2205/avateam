// Утилиты и метаданные модуля «Почта» (почтовый клиент).
// Чистые функции без сайд-эффектов — держим вне .vue-компонентов ради высокой
// когезии и удобства тестирования. Никакого any в публичных сигнатурах.

import type { Component } from 'vue';
import {
  Inbox, Send, FileText, Star, Archive, Trash2, Clock, ShieldAlert,
} from '@/components/icons';
import type { MailAddress, MailFolderKey, MailMessage, MailThread } from '../api';
import { i18n, intlLocale, t, tp } from '@/i18n';

/** Режим композера: новое письмо / ответ / ответ всем / пересылка. */
export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward';

/** Префикс синтетического threadId для плоского режима (одно письмо = «тред»). */
export const FLAT_THREAD_PREFIX = 'msg:';

/** id письма из синтетического threadId плоского режима, либо null. */
export function flatThreadMessageId(threadId: string): number | null {
  if (!threadId.startsWith(FLAT_THREAD_PREFIX)) return null;
  const n = Number(threadId.slice(FLAT_THREAD_PREFIX.length));
  return Number.isInteger(n) ? n : null;
}

/**
 * Адаптер плоского режима (threadView=off): письмо → «тред» из одного письма.
 * Сохраняет рендер MailList без изменений (он работает с MailThread[]).
 */
export function messageToThread(m: MailMessage): MailThread {
  return {
    threadId: `${FLAT_THREAD_PREFIX}${m.id}`,
    subject: m.subject,
    last: m.from,
    date: m.date,
    count: 1,
    unread: m.unread ? 1 : 0,
    starred: m.starred,
    hasAttachments: m.hasAttachments,
    isClient: m.isClient,
    preview: m.preview,
    folder: m.folder,
    contactId: m.contactId,
    contactName: m.contactName,
    labelIds: [...m.labelIds],
    messageIds: [m.id],
    mailboxEmail: m.mailboxEmail,
  };
}

/** Иконка + русская метка для папки (левая панель / заголовки). */
export interface FolderMeta {
  icon: Component;
  label: string;
}

/** Оформление папок по ключу. Порядок соответствует порядку показа. */
export const FOLDER_META: Readonly<Record<MailFolderKey, FolderMeta>> = {
  inbox: { icon: Inbox, label: i18n('Входящие') },
  outbox: { icon: Clock, label: i18n('Исходящие') },
  sent: { icon: Send, label: i18n('Отправленные') },
  drafts: { icon: FileText, label: i18n('Черновики') },
  starred: { icon: Star, label: i18n('Избранное') },
  archive: { icon: Archive, label: i18n('Архив') },
  spam: { icon: ShieldAlert, label: i18n('Спам') },
  trash: { icon: Trash2, label: i18n('Корзина') },
};

/** Метаданные папки с защитой от отсутствия ключа. */
export function folderMeta(key: MailFolderKey): FolderMeta {
  const meta = FOLDER_META[key];
  return meta ? { ...meta, label: t(meta.label) } : { icon: Inbox, label: key };
}

// Русские названия месяцев в родительном падеже для коротких дат («3 апр»).
const MONTHS_SHORT: readonly string[] = [
  i18n('янв'), i18n('фев'), i18n('мар'), i18n('апр'), i18n('мая'), i18n('июн'),
  i18n('июл'), i18n('авг'), i18n('сен'), i18n('окт'), i18n('ноя'), i18n('дек'),
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function monthShort(monthIndex: number): string {
  const raw = MONTHS_SHORT[monthIndex];
  return raw ? t(raw) : '';
}

/**
 * Дата письма для списка/шапки:
 * - сегодня → «ЧЧ:ММ»
 * - иначе → «D МММ ГГГГ» (например «3 апр 2026»)
 *
 * Было (аудит почты 16.10.2026, M9): письма этого года — «3 апр» без года.
 * Правило продукта: дата всегда с годом, без года — только время сегодняшнего.
 */
export function formatMailDate(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';

  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

  return `${d.getDate()} ${monthShort(d.getMonth())} ${d.getFullYear()}`;
}

/**
 * Момент «когда» для служебных подписей (синхронизация ящика):
 * сегодня → «сегодня в ЧЧ:ММ», иначе «ДД.ММ.ГГГГ, ЧЧ:ММ».
 */
export function formatMailMoment(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return t('сегодня в {v0}:{v1}', { v0: pad2(d.getHours()), v1: pad2(d.getMinutes()) });
  return formatMailDateFull(iso);
}

/** Полные дата+время для тултипов («ДД.ММ.ГГГГ, ЧЧ:ММ»). */
export function formatMailDateFull(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(intlLocale(), {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

const EDGE_PUNCT_RE = /^[\s«»"'„“”‘’()[\]{}.,:;—–\-!?<>]+|[\s«»"'„“”‘’()[\]{}.,:;—–\-!?<>]+$/g;

/** Инициалы из «Имя Фамилия» (или одного слова / e-mail) — для Avatar. */
export function initials(name: string | null | undefined): string {
  if (!name) return '?';
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const parts = trimmed
    .split(/\s+/)
    .map((token) => token.replace(EDGE_PUNCT_RE, ''))
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) {
    const chars = [...(parts[0] ?? '')];
    return chars.slice(0, 2).join('').toUpperCase() || '?';
  }
  const first = [...(parts[0] ?? '')][0] ?? '';
  const second = [...(parts[1] ?? '')][0] ?? '';
  return (first + second).toUpperCase() || '?';
}

/** Склонение «письмо / письма / писем» (RU) и «message / messages» (EN). */
export function pluralLetters(n: number): string {
  return tp(Math.trunc(n), ['письмо', 'письма', 'писем'], ['message', 'messages']);
}

const CID_TAG_RE = /\[\s*cid:[^\]]*\]/gi;
const REPLMARKER_RE = /\[\s*replmarker\s*\]|\breplmarker\b/gi;
const OUTLOOK_NOISE_RE = /\[\s*cid:[^\]]*\]|\[\s*replmarker\s*\]|\breplmarker\b/i;

/**
 * Очистка однострочного превью/сниппета письма от служебных токенов Exchange/Outlook
 * (`replmarker`, `[cid:image...]`). Если после удаления `[cid:...]` текста не осталось,
 * возвращает `[вложение]`.
 */
export function cleanMailPreview(raw: string | null | undefined): string {
  if (!raw) return '';
  if (!OUTLOOK_NOISE_RE.test(raw)) return raw;
  const hadCid = /\[\s*cid:[^\]]*\]/i.test(raw);
  const cleaned = raw
    .replace(CID_TAG_RE, ' ')
    .replace(REPLMARKER_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned && hadCid) return t('[вложение]');
  return cleaned;
}

/**
 * Очистка многострочного plain-text тела или сообщения чата от служебных токенов
 * Exchange/Outlook (`replmarker`, `[cid:image...]`) без изменения обычных строк.
 */
export function cleanMailPlainText(raw: string | null | undefined): string {
  if (!raw) return '';
  if (!OUTLOOK_NOISE_RE.test(raw)) return raw;
  const hadCid = /\[\s*cid:[^\]]*\]/i.test(raw);
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (!OUTLOOK_NOISE_RE.test(line)) {
      out.push(line);
      continue;
    }
    const quoteMatch = line.match(/^([>\s]*>)\s*/);
    const quotePrefix = quoteMatch?.[1] ?? '';
    const rest = quotePrefix ? line.slice(quoteMatch![0].length) : line;
    const stripped = rest
      .replace(CID_TAG_RE, ' ')
      .replace(REPLMARKER_RE, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    if (!stripped) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      continue;
    }
    out.push(quotePrefix ? `${quotePrefix} ${stripped}` : stripped);
  }
  const cleaned = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned && hadCid) return t('[вложение]');
  return cleaned;
}

const BYTE_UNITS: readonly string[] = [i18n('Б'), i18n('КБ'), i18n('МБ'), i18n('ГБ'), i18n('ТБ')];

/** Человекочитаемый размер вложения («24,5 КБ»). */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return t('0 Б');
  const exp = Math.min(Math.floor(Math.log(n) / Math.log(1024)), BYTE_UNITS.length - 1);
  const rawUnit = BYTE_UNITS[exp];
  const unit = rawUnit ? t(rawUnit) : t('Б');
  const value = n / 1024 ** exp;
  const rounded = exp === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded.toLocaleString(intlLocale())} ${unit}`;
}

/** Отображаемое имя адреса: имя, иначе e-mail. */
export function addrLabel(a: MailAddress | null | undefined): string {
  if (!a) return '';
  const name = a.name?.trim();
  return name || a.email;
}

/** «Имя <email>» либо просто e-mail, если имени нет. */
export function addrFull(a: MailAddress | null | undefined): string {
  if (!a) return '';
  const name = a.name?.trim();
  return name ? `${name} <${a.email}>` : a.email;
}

/** Список адресов через запятую (имя || e-mail). */
export function addrListLabel(list: readonly MailAddress[] | null | undefined): string {
  if (!list || list.length === 0) return '';
  return list.map(addrLabel).join(', ');
}

/** Список адресов как строка e-mail через запятую (для префилла полей композера). */
export function addrListEmails(list: readonly MailAddress[] | null | undefined): string {
  if (!list || list.length === 0) return '';
  return list.map((a) => a.email).filter(Boolean).join(', ');
}

/**
 * Адресаты обычного «Ответить»: отправителю входящего письма; при ответе на
 * собственное отправленное письмо — исходным адресатам из «Кому» (без своих
 * адресов и повторов), чтобы письмо не уходило самому себе (#753).
 */
export function replyRecipients(
  base: {
    direction?: 'in' | 'out';
    from: MailAddress;
    to: readonly MailAddress[];
    mailboxEmail?: string | null;
  },
  ownEmails: readonly string[],
): string {
  const own = new Set(
    [...ownEmails, base.mailboxEmail ?? ''].map((e) => e.trim().toLowerCase()).filter(Boolean),
  );
  const fromEmail = base.from.email.trim();
  const fromKey = fromEmail.toLowerCase();
  const fromIsMe = base.direction === 'out' || own.has(fromKey);
  if (!fromIsMe) return fromEmail;

  const seen = new Set<string>(own);
  if (fromKey) seen.add(fromKey);
  const take = (a: MailAddress): boolean => {
    const key = a.email.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  return addrListEmails(base.to.filter(take));
}

/**
 * Адресаты «Ответить всем»: отправителю — в «Кому», остальным — в копию; свои
 * адреса и повторы выбрасываем. Было: в копию ставился и собственный адрес,
 * и ответ приходил самому себе во «Входящие» (аудит почты 16.10.2026).
 */
export function replyAllRecipients(
  base: {
    direction?: 'in' | 'out';
    from: MailAddress;
    to: readonly MailAddress[];
    cc: readonly MailAddress[];
    mailboxEmail?: string | null;
  },
  ownEmails: readonly string[],
): { to: string; cc: string } {
  const own = new Set(
    [...ownEmails, base.mailboxEmail ?? ''].map((e) => e.trim().toLowerCase()).filter(Boolean),
  );
  const fromEmail = base.from.email.trim();
  const fromKey = fromEmail.toLowerCase();
  const fromIsMe = base.direction === 'out' || own.has(fromKey);
  const seen = new Set<string>(own);
  if (fromIsMe && fromKey) seen.add(fromKey);
  const take = (a: MailAddress): boolean => {
    const key = a.email.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  // Отвечаем на своё же письмо — «Кому» это те, кому оно было адресовано.
  const toList = fromIsMe ? base.to.filter(take) : [base.from].filter(take);
  const ccList = [...(fromIsMe ? [] : base.to), ...base.cc].filter(take);
  return { to: addrListEmails(toList), cc: addrListEmails(ccList) };
}

/**
 * Цитирование тела для ответа/пересылки: каждая строка с префиксом «> ».
 * Используется при формировании тела письма в композере.
 */
export function quoteBody(orig: string | null | undefined): string {
  if (!orig) return '';
  return orig
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/** Тема с префиксом, без дублирования уже существующего («Re:», «Fwd:»). */
export function prefixedSubject(prefix: 'Re' | 'Fwd', subject: string | null | undefined): string {
  const base = (subject ?? '').trim();
  const re = new RegExp(`^${prefix}:`, 'i');
  if (re.test(base)) return base;
  return base ? `${prefix}: ${base}` : `${prefix}:`;
}
