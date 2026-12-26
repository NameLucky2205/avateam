// Письмо клиенту из окна дела: привязка к записи и файлы записи во вложениях.
//
// Было (GitLab #127, 19.10.2026): «Клиенту» в окне дела Документооборота
// отправляло письмо без связи с делом — в ленте дела его не было, если адрес
// получателя не узнавался однозначно (тестовый ящик стоял у нескольких
// контактов), — и приложить сформированный договор было нельзя.
// Стало: письмо с recordId пишется в ленту этой записи (та же строка
// record_actions, что у писем контакта, — повтор узнаётся по номеру письма), а
// выбранные файлы записи уходят вложениями. Файлы копируются строками:
// хранилище делит содержимое по контрольной сумме.

import type pg from 'pg';
import { getRecord, type Viewer } from '../records.js';
import { checkAttachmentLimits } from './compose-attachments.js';
import { appendMailToContactFeed } from './contact-link.js';

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

/**
 * Привязать письмо к записи вправе тот, кто её видит, и только сотрудник:
 * внешняя учётка не пишет во внутреннюю ленту. Чужую запись не отличаем от
 * несуществующей.
 */
export async function assertMailRecord(viewer: Viewer, recordId: number): Promise<void> {
  if (!viewer.isStaff) throw httpError(403, 'Привязывать письма к записям могут только сотрудники');
  if (!(await getRecord(recordId, viewer))) throw httpError(404, 'Запись для письма не найдена');
}

interface FileRow { id: number; filename: string; mimeType: string | null; sizeBytes: string | number; storageKey: string; sha256: string | null; isHidden?: boolean; isDraft?: boolean }

/**
 * Файлы записи — вложениями письма очереди. Файл не этой записи или без
 * содержимого — отказ целиком: письмо без обещанного договора хуже, чем
 * ошибка до отправки.
 */
export async function attachRecordFiles(
  c: pg.PoolClient, recordId: number, messageId: number, attachmentIds: readonly number[],
): Promise<void> {
  const ids = [...new Set(attachmentIds)];
  if (!ids.length) return;
  const files = (await c.query(
    `SELECT id, filename, mime_type AS "mimeType", size_bytes AS "sizeBytes", storage_key AS "storageKey", sha256,
      is_hidden AS "isHidden",is_draft AS "isDraft"
       FROM record_attachments WHERE record_id = $1 AND id = ANY($2::bigint[]) AND storage_key IS NOT NULL
         AND NOT is_hidden AND NOT is_draft`,
    [recordId, ids]
  )).rows.filter((file: FileRow) => !file.isHidden && !file.isDraft) as FileRow[];
  if (files.length !== ids.length) throw httpError(404, 'Файл для вложения не найден у этой записи — обновите окно');
  let total = { count: 0, bytes: 0 };
  for (const file of files) {
    const size = Number(file.sizeBytes);
    const problem = checkAttachmentLimits(total, size);
    if (problem) throw httpError(413, `${file.filename}: ${problem}`);
    total = { count: total.count + 1, bytes: total.bytes + size };
    await c.query(
      `INSERT INTO email_attachments (message_id, filename, mime_type, size_bytes, storage_key, sha256)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (message_id, filename, COALESCE(sha256, '')) DO NOTHING`,
      [messageId, file.filename, file.mimeType, size, file.storageKey, file.sha256]
    );
  }
}

/** Письмо — в ленту записи; повторный вызов ничего не дублирует. */
export async function linkSentToRecord(
  recordId: number, messageId: number,
  msg: { subject: string; text: string; fromName: string | null; fromEmail: string },
): Promise<void> {
  await appendMailToContactFeed(recordId, messageId, { ...msg, direction: 'out' });
}
