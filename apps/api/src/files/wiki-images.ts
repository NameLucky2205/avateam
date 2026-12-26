// Картинки статей вики: приём и выдача.
//
// В вики тот же редактор страницы, что у задач, а санитайзер пропускает <img>
// только с адресом /api/files/<sha256> — картинка обязана лежать у нас.
// Статья вики не запись, в record_attachments ей места нет, поэтому метаданные
// живут в dev_wiki_images. Права — как у самой статьи (GitLab #134): приложить
// картинку — автор и администратор, увидеть — тот, кому видна статья.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import { putFile, exists as fileExists } from './storage.js';
import { sniffImageMime, safeFilename } from './image-type.js';
import { IMAGE_MAX_BYTES, type ServableImage, type StoredImage } from './record-images.js';
import { assertWikiEditable, wikiFileAccess } from '../dev/wiki-access.js';

/** Ключ в адресе — sha256 содержимого: 64 hex-символа. */
const KEY_RE = /^[a-f0-9]{64}$/;

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export async function storeWikiImage(
  viewer: Viewer,
  pageId: number,
  body: Buffer,
  rawName?: string
): Promise<StoredImage> {
  if (!viewer.isStaff) throw httpError(403, 'Вики доступна только сотрудникам');
  const acc = await accountId();
  // Картинка — правка статьи: автор и администратор; закрытая чужая — 404.
  await assertWikiEditable(pageId, viewer);
  if (!Buffer.isBuffer(body) || body.length === 0) throw httpError(400, 'Пустое тело запроса');
  if (body.length > IMAGE_MAX_BYTES) throw httpError(413, 'Файл слишком большой');

  // Тип определяем по содержимому: Content-Type и расширение задаёт отправитель.
  const mime = sniffImageMime(body);
  if (!mime) throw httpError(415, 'Поддерживаются только PNG, JPEG, GIF и WebP');

  const filename = safeFilename(rawName, mime);
  const stored = await putFile(body);

  // Тот же скриншот, вставленный в статью дважды, — одна строка, не две.
  const row = (await pool.query(
    `INSERT INTO dev_wiki_images
       (account_id, page_id, filename, mime_type, size_bytes, storage_key, sha256, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (page_id, sha256) DO UPDATE SET filename = EXCLUDED.filename
     RETURNING id`,
    [acc, pageId, filename, mime, stored.size, stored.storageKey, stored.sha256, viewer.userId]
  )).rows[0] as { id: number };

  return {
    id: Number(row.id),
    key: stored.sha256,
    url: `/api/files/${stored.sha256}`,
    filename,
    mime,
    size: stored.size,
  };
}

/** Картинка вики по ключу. null — нет такой, не сотрудник или файла нет на диске. */
export async function resolveWikiImage(viewer: Viewer, key: string): Promise<ServableImage | null> {
  if (!viewer.isStaff || !KEY_RE.test(key)) return null;
  const acc = await accountId();
  const access = wikiFileAccess(viewer, acc, key);
  const row = (await pool.query(
    `SELECT filename, mime_type AS "mimeType", storage_key AS "storageKey"
       FROM dev_wiki_images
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
