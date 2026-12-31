// Картинки страницы записи: приём и выдача.
//
// Санитайзер страницы (record-page/model.ts) пропускает <img> только с адресом
// /api/files/<sha256>, то есть картинка обязана лежать в нашем хранилище. Здесь
// обе половины этого пути.
//
// Логика вынесена из маршрутов, чтобы её можно было проверить так же, как всё
// остальное в проекте, — вызовом функции на живой базе, без поднятия HTTP.

import { t } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { can } from '../permissions.js';
import { getRecord, type Viewer } from '../records.js';
import { isRecordAuditor } from '../records/assignees.js';
import { putFile, exists as fileExists } from './storage.js';
import { sniffImageMime, safeFilename, type ImageMime } from './image-type.js';
import { attachmentReadSql, canReadAttachment, type AttachmentVisibility } from './attachment-visibility.js';

/** Потолок размера картинки. Больше — это уже не иллюстрация в описании. */
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** Ключ в адресе — sha256 содержимого: 64 hex-символа, один сегмент без слэшей. */
const KEY_RE = /^[a-f0-9]{64}$/;

export interface StoredImage {
  id: number;
  key: string;
  url: string;
  filename: string;
  mime: ImageMime;
  size: number;
}

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

/**
 * Сохранить картинку в запись.
 *
 * Права на файл — права на запись: картинка из описания договора не должна
 * попадать к тому, кто самого договора не видит.
 */
/** Допустимые MIME-типы для inline-выдачи через GET /api/files/:key (запрет HTML/SVG XSS). */
const INLINE_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

export async function storeRecordImage(
  viewer: Viewer,
  recordId: number,
  body: Buffer,
  rawName?: string
): Promise<StoredImage> {
  const record = await getRecord(recordId, viewer);
  if (!record) throw httpError(404, 'Запись не найдена');
  const typeKey = typeof record.objectTypeKey === 'string' ? record.objectTypeKey : null;
  if (!typeKey || !(await can(typeKey, viewer.role, 'edit'))) {
    throw httpError(403, 'Недостаточно прав: редактирование записей этого типа запрещено');
  }
  if (await isRecordAuditor(recordId, viewer.userId)) {
    throw httpError(403, t('Роль «наблюдатель» на этой записи — доступно только чтение'));
  }
  if (!Buffer.isBuffer(body) || body.length === 0) throw httpError(400, 'Пустое тело запроса');
  if (body.length > IMAGE_MAX_BYTES) throw httpError(413, 'Файл слишком большой');

  // Тип определяем по содержимому: Content-Type и расширение задаёт отправитель.
  const mime = sniffImageMime(body);
  if (!mime) throw httpError(415, 'Поддерживаются только PNG, JPEG, GIF и WebP');

  const filename = safeFilename(rawName, mime);
  const stored = await putFile(body);
  const acc = await accountId();

  // Повторная вставка той же картинки в ту же запись не должна плодить вложения:
  // человек копирует один и тот же скриншот в описание не по одному разу.
  // При совпадении не перезаписываем существующее вложение (имя и автора):
  // переименование доступно только через renameAttachment с проверкой прав и записью в историю (#585).
  // При первом сохранении фиксируем uploaded_by, чтобы автор мог переименовать или удалить файл (#584).
  let row: { id: number; filename: string } | undefined;
  for (let attempt = 0; attempt < 2 && !row; attempt += 1) {
    row = (await pool.query(
      `INSERT INTO record_attachments
         (account_id, record_id, filename, mime_type, size_bytes, storage_key, sha256, source, external_id, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'upload',$7,$8)
       ON CONFLICT (record_id, source, external_id) WHERE external_id IS NOT NULL
         DO NOTHING
       RETURNING id, filename`,
      [acc, recordId, filename, mime, stored.size, stored.storageKey, stored.sha256, viewer.userId]
    )).rows[0] as { id: number; filename: string } | undefined;

    if (!row) {
      row = (await pool.query(
        `SELECT id, filename
           FROM record_attachments
          WHERE account_id=$1 AND record_id=$2 AND source='upload' AND external_id=$3
            AND is_hidden = false AND is_draft = false
          LIMIT 1`,
        [acc, recordId, stored.sha256]
      )).rows[0] as { id: number; filename: string } | undefined;
    }
  }
  if (!row) throw httpError(409, t('Не удалось сохранить изображение — повторите попытку'));

  return {
    id: Number(row.id),
    key: stored.sha256,
    url: `/api/files/${stored.sha256}`,
    filename: row.filename,
    mime,
    size: stored.size,
  };
}

export interface ServableImage {
  filename: string;
  mimeType: string;
  storageKey: string;
}

/**
 * Найти картинку по ключу с проверкой прав. null — нет такой либо не видна.
 *
 * Одно содержимое может висеть на нескольких записях (хранилище дедуплицирует
 * по sha256). Доступ есть, если видна ХОТЯ БЫ ОДНА из них: иначе картинка
 * пропала бы у того, кому доступна только вторая запись.
 *
 * «Не видно» и «нет вовсе» отвечаем одинаково — иначе по коду ответа можно
 * перебором узнать, какие файлы вообще есть в аккаунте.
 */
export async function resolveImageForViewer(
  viewer: Viewer,
  key: string
): Promise<ServableImage | null> {
  if (!KEY_RE.test(key)) return null;

  const acc = await accountId();
  const params: unknown[] = [acc, key];
  const visibility = attachmentReadSql(viewer, params, '');
  const rows = (await pool.query(
    `SELECT record_id AS "recordId", filename, mime_type AS "mimeType", storage_key AS "storageKey",
      is_hidden AS "isHidden",is_draft AS "isDraft",uploaded_by AS "uploadedBy"
       FROM record_attachments
      WHERE account_id=$1 AND sha256=$2 AND storage_key IS NOT NULL
        AND mime_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp') ${visibility}
      ORDER BY id`,
    params
  )).rows as Array<{ recordId: number; filename: string; mimeType: string | null; storageKey: string } & AttachmentVisibility>;

  for (const r of rows) {
    if (!r.mimeType || !INLINE_IMAGE_MIMES.has(r.mimeType)) continue;
    if (!canReadAttachment(r, viewer)) continue;
    if (await getRecord(r.recordId, viewer)) {
      if (!(await fileExists(r.storageKey))) return null;
      return {
        filename: r.filename,
        mimeType: r.mimeType,
        storageKey: r.storageKey,
      };
    }
  }
  return null;
}
