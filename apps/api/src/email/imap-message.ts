// Разбор письма, принятого по IMAP, в форму email_messages: адреса, ветка,
// вложения. Общее для «Входящих», спама и «Отправленных» (imap-ingest.ts,
// imap-sent.ts). Пишет superuser-пулом (bypass): фон вне запроса.

import type { AddressObject, ParsedMail } from 'mailparser';
import { bypassQuery, type Db } from '../db.js';
import { putFile } from '../files/storage.js';
import { log } from '../logger.js';

const lg = log('mail-link');

export const HTML_MAX_LEN = 100_000;   // как в model.ts — разумный предел размера HTML-тела
export const TEXT_MAX_LEN = 200_000;

export interface MailAddress { name: string | null; email: string; }

/** Первый адрес из распарсенного заголовка From. */
export function firstFrom(addr: AddressObject | AddressObject[] | undefined): MailAddress {
  const obj = Array.isArray(addr) ? addr[0] : addr;
  const v = obj?.value?.[0];
  return { name: v?.name || null, email: (v?.address || '').toLowerCase() };
}

/** Все адреса заголовка (To/Cc/Bcc) → MailAddress[] в форме, которую хранит app. */
export function addrList(addr: AddressObject | AddressObject[] | undefined): MailAddress[] {
  if (!addr) return [];
  const objs = Array.isArray(addr) ? addr : [addr];
  return objs.flatMap((o) => (o.value || []).map((v) => ({ name: v.name || null, email: (v.address || '').toLowerCase() })))
    .filter((a) => a.email.length > 0);
}

/** Длина List-Id, которую храним: идентификатор рассылки, а не текст. */
const LIST_ID_MAX_LEN = 500;

/**
 * List-Id письма. mailparser складывает все заголовки List-* в один ключ
 * `list` ({ id: { id, name } }), а не в `list-id`: искать по имени заголовка
 * бесполезно. Сырой заголовок берём запасным путём — для писем, где разбор
 * его не узнал.
 */
export function listIdOf(headers: Map<string, unknown> | undefined): string | null {
  if (!headers) return null;
  const list = headers.get('list') as { id?: { id?: string; name?: string } } | undefined;
  const raw = list?.id?.id ?? list?.id?.name ?? headers.get('list-id');
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/^<|>$/g, '').toLowerCase();
  return value ? value.slice(0, LIST_ID_MAX_LEN) : null;
}

/**
 * Кандидаты в родителя письма, ближайший первым: In-Reply-To, затем
 * References с конца (последний в цепочке — тот, на кого отвечали).
 */
export function parentCandidates(inReplyTo: string | undefined, references: string | string[] | undefined): string[] {
  const refs = Array.isArray(references) ? references : references ? references.split(/\s+/) : [];
  const ordered = [inReplyTo, ...refs.slice().reverse()]
    .map((v) => (v ?? '').trim())
    .filter((v) => v.length > 0);
  return [...new Set(ordered)].slice(0, 20);
}

/** Родитель письма в ящике — по In-Reply-To, затем по References. */
export async function findParent(
  mailboxId: number, inReplyTo: string | undefined, references?: string | string[],
): Promise<{ id: number; threadId: string | null } | null> {
  const candidates = parentCandidates(inReplyTo, references);
  if (candidates.length === 0) return null;
  // Порядок кандидатов важен: ближайший родитель, а не корень ветки.
  const rows = (await bypassQuery(
    `SELECT m.id, m.thread_id AS "threadId", c.ord
       FROM unnest($2::text[]) WITH ORDINALITY AS c(mid, ord)
       JOIN email_messages m ON m.mailbox_id = $1 AND m.message_id = c.mid
      ORDER BY c.ord LIMIT 1`,
    [mailboxId, candidates]
  )).rows as Array<{ id: number; threadId: string | null }>;
  const parent = rows[0];
  return parent ? { id: Number(parent.id), threadId: parent.threadId } : null;
}

/** thread_id: если письмо — ответ на уже принятое, наследуем его тред. */
export async function threadIdFor(
  mailboxId: number, messageId: string, inReplyTo: string | undefined, references?: string | string[],
): Promise<string> {
  const parent = await findParent(mailboxId, inReplyTo, references);
  return parent?.threadId ?? messageId;
}

/** Предел на одно вложение: письмо с гигабайтным файлом не должно съесть диск. */
const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;

/**
 * Сохранить вложения письма: содержимое — в файловое хранилище, метаданные — в БД.
 * Раньше вложения не сохранялись вовсе, поэтому терялись и документы, и файлы
 * приглашений .ics, из которых берётся время встречи.
 */
export async function saveAttachments(messageId: number, parsed: ParsedMail, transaction?: Db): Promise<void> {
  for (const att of parsed.attachments ?? []) {
    const content = att.content as Buffer | undefined;
    if (!content || content.length === 0 || content.length > MAX_ATTACHMENT_BYTES) continue;
    const filename = (att.filename || 'файл').slice(0, 255);
    try {
      const stored = await putFile(content);
      const db = transaction ?? { query: bypassQuery };
      await db.query(
        `INSERT INTO email_attachments
           (message_id, filename, mime_type, size_bytes, storage_key, sha256, content_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (message_id, filename, COALESCE(sha256, '')) DO NOTHING`,
        [messageId, filename, att.contentType ?? null, stored.size,
         stored.storageKey, stored.sha256, att.cid ?? null]
      );
    } catch (e) {
      // При входящем письме сбой откатывает и письмо. Для отдельного импорта
      // отправленных сохраняем прежнюю обработку ошибки каждого файла.
      if (transaction) throw e;
      // При импорте отправленных сбой отдельного вложения остаётся в журнале.
      lg.warn({ err: e, messageId, filename, size: content.length }, 'вложение письма не сохранено');
    }
  }
}
