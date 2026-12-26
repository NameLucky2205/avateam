// Вложения статей вики: приём и выдача.
//
// Картинка статьи показывается в тексте, вложение — только скачивается. Отсюда
// два отличия от wiki-images.ts: тип НЕ определяется по сигнатуре (форматов
// документов десятки, и сигнатуры у doc/docx/zip общие), а отдаётся он всегда
// как загрузка и никогда как страница. Поэтому опасный тип и не страшен: чужой
// HTML, сохранённый на диск, вредит только тогда, когда браузер согласится его
// показать — а он не согласится.
//
// Ссылку может открыть только сотрудник с доступом к статье.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import { putFile, exists as fileExists } from './storage.js';
import { assertWikiEditable, wikiSecretFileGate, wikiFileAccess } from '../dev/wiki-access.js';

/** Ключ в адресе — sha256 содержимого: 64 hex-символа. */
const KEY_RE = /^[a-f0-9]{64}$/;

/** Потолок на вложение. Больше — это уже не документ, а выгрузка базы. */
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Тип для заголовка ответа. Список намеренно короткий: всё незнакомое уезжает
 * как поток байтов. Ни html, ни svg, ни xml здесь нет и быть не должно —
 * с ними браузер начинает разбираться сам.
 */
const SERVABLE_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  csv: 'text/csv',
  txt: 'text/plain',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

export function attachmentMime(filename: string): string {
  const ext = filename.includes('.') ? filename.split('.').pop()!.toLowerCase() : '';
  return SERVABLE_TYPES[ext] ?? 'application/octet-stream';
}

/**
 * Имя файла для хранения и заголовка ответа: без путей, управляющих символов и
 * без кавычек — они ломают Content-Disposition.
 */
export function safeAttachmentName(raw: string | undefined): string {
  const base = (raw ?? '')
    .replace(/[\\/]/g, ' ')
    .replace(/[\u0000-\u001f\u007f"]/g, '')
    .trim()
    .slice(0, 200);
  return base || 'файл';
}

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export interface StoredAttachment {
  id: number;
  key: string;
  url: string;
  filename: string;
  mime: string;
  size: number;
}

export async function storeWikiAttachment(
  viewer: Viewer,
  pageId: number,
  body: Buffer,
  rawName?: string
): Promise<StoredAttachment> {
  if (!viewer.isStaff) throw httpError(403, 'Вики доступна только сотрудникам');
  const acc = await accountId();
  // Файл — правка статьи: автор и администратор; закрытая чужая — 404 (GitLab #134).
  await assertWikiEditable(pageId, viewer);
  if (!Buffer.isBuffer(body) || body.length === 0) throw httpError(400, 'Пустое тело запроса');
  if (body.length > ATTACHMENT_MAX_BYTES) throw httpError(413, 'Файл слишком большой');

  const filename = safeAttachmentName(rawName);
  // Файл ключей (.env, .pem…) — сотруднику 400, у администратора статья
  // закрывается: скачать его по ключу смог бы любой, кто видит статью (#134).
  const secretFile = await wikiSecretFileGate(viewer, filename);
  const mime = attachmentMime(filename);
  const stored = await putFile(body);

  // Один и тот же файл, приложенный к статье дважды, — одна строка, не две.
  const row = (await pool.query(
    `WITH restricted AS (
       UPDATE dev_wiki_pages SET admin_only = true WHERE id = $2 AND account_id = $1 AND $9::boolean
     )
     INSERT INTO dev_wiki_attachments
       (account_id, page_id, filename, mime_type, size_bytes, storage_key, sha256, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (page_id, sha256) DO UPDATE SET filename = EXCLUDED.filename
     RETURNING id`,
    [acc, pageId, filename, mime, stored.size, stored.storageKey, stored.sha256,
     viewer.userId ?? null, secretFile]
  )).rows[0] as { id: number };

  return {
    id: Number(row.id),
    key: stored.sha256,
    url: `/api/wiki-files/${stored.sha256}`,
    filename,
    mime,
    size: stored.size,
  };
}

export interface ServableAttachment {
  filename: string;
  mimeType: string;
  storageKey: string;
}

/** Вложение вики по ключу. null — нет такого, не сотрудник или файла нет на диске. */
export async function resolveWikiAttachment(
  viewer: Viewer, key: string
): Promise<ServableAttachment | null> {
  if (!viewer.isStaff || !KEY_RE.test(key)) return null;
  const acc = await accountId();
  const access = wikiFileAccess(viewer, acc, key);
  const row = (await pool.query(
    `SELECT filename, mime_type AS "mimeType", storage_key AS "storageKey"
       FROM dev_wiki_attachments
      WHERE account_id = $1 AND sha256 = $2 AND ${access.sql}
      ORDER BY id LIMIT 1`,
    access.params
  )).rows[0] as { filename: string; mimeType: string | null; storageKey: string } | undefined;
  if (!row || !(await fileExists(row.storageKey))) return null;
  return {
    filename: row.filename,
    mimeType: row.mimeType ?? 'application/octet-stream',
    storageKey: row.storageKey,
  };
}
