// Вложения письма, которое человек пишет: «Прикрепить файл» и пересылка.
//
// Было (аудит почты 16.10.2026): кнопка «Прикрепить файл» показывала файл в
// окне письма, но на сервер он не уходил — получатель получал письмо без
// вложения, и об этом никто не узнавал.
//
// Стало: файл сразу кладётся в хранилище и привязывается к ЧЕРНОВИКУ письма
// (email_attachments.message_id = id черновика). Отправка превращает этот же
// черновик в письмо очереди — вложения остаются при нём, и воркер отправки
// берёт их оттуда. Отдельной таблицы «загрузок» не нужно, и уборка файлов
// (files/gc.ts) уже знает email_attachments.

import type pg from 'pg';
import { pool, tx } from '../db.js';
import { putFile } from '../files/storage.js';
import { dropUnreferenced } from '../files/gc.js';
import {
  MAIL_ATTACHMENT_MAX_BYTES, MAIL_ATTACHMENTS_MAX_COUNT, MAIL_TOTAL_ATTACHMENTS_MAX_BYTES,
} from './attachment-limits.js';

export interface ComposeAttachment {
  id: number;
  filename: string;
  mimeType: string;
  size: number;
}

export interface UploadedFile {
  name: string;
  mimeType: string | null;
  content: Buffer;
}

const MB = 1024 * 1024;

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

/** Имя файла без путей и управляющих символов: оно уйдёт в заголовок письма. */
export function safeFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (clean || 'файл').slice(0, 200);
}

/**
 * Можно ли добавить файл: проверка пределов. Чистая функция — её проверяют
 * тестами без базы.
 */
export function checkAttachmentLimits(
  current: { count: number; bytes: number }, incomingBytes: number
): string | null {
  if (incomingBytes <= 0) return 'Пустой файл';
  if (incomingBytes > MAIL_ATTACHMENT_MAX_BYTES) {
    return `Файл больше ${MAIL_ATTACHMENT_MAX_BYTES / MB} МБ — почтовые серверы такое не примут`;
  }
  if (current.count >= MAIL_ATTACHMENTS_MAX_COUNT) {
    return `К одному письму можно приложить не больше ${MAIL_ATTACHMENTS_MAX_COUNT} файлов`;
  }
  if (current.bytes + incomingBytes > MAIL_TOTAL_ATTACHMENTS_MAX_BYTES) {
    return `Вложения письма вместе больше ${MAIL_TOTAL_ATTACHMENTS_MAX_BYTES / MB} МБ — уберите что-нибудь или отправьте ссылкой`;
  }
  return null;
}

/** Черновик своего ящика — иначе 404 (чужой черновик не отличаем от несуществующего). */
async function assertOwnDraft(db: pg.PoolClient, mailboxId: number, draftId: number): Promise<void> {
  const row = await db.query(
    `SELECT 1 FROM email_messages WHERE id=$1 AND mailbox_id=$2 AND folder='drafts' FOR UPDATE`,
    [draftId, mailboxId]
  );
  if (!row.rowCount) throw httpError(404, 'Черновик не найден — сохраните письмо и попробуйте ещё раз');
}

/** Приложить файл к черновику. */
export async function addDraftAttachment(
  mailboxId: number, draftId: number, file: UploadedFile
): Promise<ComposeAttachment> {
  return tx(async (client) => {
    // FOR UPDATE на черновике: два файла, загружаемые разом, иначе оба
    // прошли бы проверку суммарного размера по одному и тому же «было».
    await assertOwnDraft(client, mailboxId, draftId);
    const totals = (await client.query(
      `SELECT count(*)::int AS count, COALESCE(sum(size_bytes), 0)::bigint AS bytes
         FROM email_attachments WHERE message_id = $1`,
      [draftId]
    )).rows[0] as { count: number; bytes: string };
    const problem = checkAttachmentLimits(
      { count: Number(totals.count), bytes: Number(totals.bytes) }, file.content.length
    );
    if (problem) throw httpError(413, problem);

    const stored = await putFile(file.content);
    const inserted = (await client.query(
      `INSERT INTO email_attachments (message_id, filename, mime_type, size_bytes, storage_key, sha256)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (message_id, filename, COALESCE(sha256, '')) DO UPDATE SET filename = EXCLUDED.filename
       RETURNING id, filename, mime_type AS "mimeType", size_bytes AS "sizeBytes"`,
      [draftId, safeFilename(file.name), file.mimeType, stored.size, stored.storageKey, stored.sha256]
    )).rows[0] as { id: number; filename: string; mimeType: string | null; sizeBytes: string };
    return {
      id: Number(inserted.id), filename: inserted.filename,
      mimeType: inserted.mimeType ?? 'application/octet-stream', size: Number(inserted.sizeBytes),
    };
  });
}

/** Убрать файл из черновика; содержимое — с диска, если на него больше никто не ссылается. */
export async function removeDraftAttachment(mailboxId: number, draftId: number, attachmentId: number): Promise<void> {
  const removed = (await pool.query(
    `DELETE FROM email_attachments a
      USING email_messages m
      WHERE a.id = $1 AND a.message_id = $2 AND m.id = a.message_id
        AND m.mailbox_id = $3 AND m.folder = 'drafts'
      RETURNING a.storage_key AS "storageKey"`,
    [attachmentId, draftId, mailboxId]
  )).rows[0] as { storageKey: string | null } | undefined;
  if (!removed) throw httpError(404, 'Вложение не найдено');
  if (removed.storageKey) await dropUnreferenced([removed.storageKey]);
}

/**
 * Пересылка: вложения исходного письма — в новое. Содержимое не копируется:
 * хранилище делит файл по контрольной сумме, копируются только строки.
 * Исходное письмо обязано быть из того же ящика — иначе чужие файлы.
 */
export async function copyMessageAttachments(
  c: pg.PoolClient, mailboxId: number, fromMessageId: number, toMessageId: number,
  opts: { withInline?: boolean } = {}
): Promise<number> {
  // Без черновика человек не видел, что уходит: встроенные картинки (логотип
  // подписи) тогда не прикладываем — они ушли бы файлами, которых он не выбирал.
  const inline = opts.withInline === false ? ' AND a.content_id IS NULL' : '';
  const res = await c.query(
    `INSERT INTO email_attachments (message_id, filename, mime_type, size_bytes, storage_key, sha256, content_id)
     SELECT $2, a.filename, a.mime_type, a.size_bytes, a.storage_key, a.sha256, a.content_id
       FROM email_attachments a
       JOIN email_messages src ON src.id = a.message_id AND src.mailbox_id = $3
      WHERE a.message_id = $1 AND a.storage_key IS NOT NULL${inline}
     ON CONFLICT (message_id, filename, COALESCE(sha256, '')) DO NOTHING`,
    [fromMessageId, toMessageId, mailboxId]
  );
  return res.rowCount ?? 0;
}
