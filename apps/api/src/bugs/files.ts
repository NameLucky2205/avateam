// Вложения багрепорта: снимки и файлы, приложенные и при отправке, и после.
//
// Автоматический снимок экрана остался там, где был, — в колонке
// bug_reports.screenshot: он один, делается сам и переписывать из-за него сотню
// живых репортов незачем. Всё, что человек приложил руками, живёт здесь.
//
// Файл кладём в общее хранилище (files/storage.ts) и отдаём по паре
// «репорт + id вложения», а не по одному sha: ключ содержимого одинаков у двух
// репортов с одним и тем же снимком, и по нему нельзя проверить, тот ли репорт
// человеку показывать.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { putFile, exists as fileExists } from '../files/storage.js';
import { dropUnreferenced } from '../files/gc.js';
import { sniffImageMime } from '../files/image-type.js';
// Имя и тип по расширению считаются ровно так же, как у вложений вики:
// правила безопасные и уже проверены (ни html, ни svg в отдаваемых типах).
import { attachmentMime, safeAttachmentName } from '../files/wiki-attachments.js';
import { displayNameSql } from '../user-name.js';
import { t } from '@avateam/shared';

/*
 * Потолки вложений репорта.
 *
 * Без потолка к репорту однажды приложат дамп базы: место на боевом стенде
 * общее с самой базой и бэкапами, и «просто файл» в поддержке стоит дороже,
 * чем кажется. 25 МБ — решение владельца продукта: снимок экрана весит сотни
 * килобайт, а запись экрана на пару минут в десять уже не влезает.
 *
 * Счёт файлов ограничиваем отдельно: десять снимков по мегабайту проходят по
 * размеру каждый, а вместе превращают репорт в свалку, в которой разбирающий
 * не найдёт нужный кадр.
 */
export const BUG_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const BUG_FILES_PER_REPORT = 10;

export interface BugFile {
  id: number;
  filename: string;
  mime: string;
  size: number;
  /** Картинку консоль показывает миниатюрой, видео — встроенным плеером, остальное — строкой со скрепкой. */
  isImage: boolean;
  isVideo: boolean;
  url: string;
  authorName: string | null;
  createdAt: string;
}

/** Проверяет сигнатуру контейнера WebM/Matroska (EBML 0x1A 0x45 0xDF 0xA3). */
export function sniffVideoMime(body: Buffer): 'video/webm' | null {
  if (
    body.length >= 4
    && body[0] === 0x1a
    && body[1] === 0x45
    && body[2] === 0xdf
    && body[3] === 0xa3
  ) {
    return 'video/webm';
  }
  return null;
}

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

function toBugFile(r: Record<string, unknown>): BugFile {
  const mime = String(r.mime ?? 'application/octet-stream');
  return {
    id: Number(r.id),
    filename: String(r.filename),
    mime,
    size: Number(r.size ?? 0),
    isImage: mime.startsWith('image/'),
    isVideo: mime === 'video/webm',
    url: `/api/bug-reports/${Number(r.reportId)}/files/${Number(r.id)}`,
    authorName: (r.authorName as string) || null,
    createdAt: new Date(String(r.createdAt)).toISOString(),
  };
}

export async function listBugFiles(reportId: number): Promise<BugFile[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT f.id, f.report_id AS "reportId", f.filename, f.mime_type AS mime,
            f.size_bytes AS size, f.created_at AS "createdAt",
            ${displayNameSql('u')} AS "authorName"
       FROM bug_report_files f
       LEFT JOIN users u ON u.id = f.created_by
      WHERE f.report_id = $1 AND f.account_id = $2
      ORDER BY f.id`,
    [reportId, acc]
  )).rows as Record<string, unknown>[];
  return rows.map(toBugFile);
}

/**
 * Принять вложение.
 *
 * Тип определяем двояко: картинку — по сигнатуре (её потом показывают прямо в
 * консоли, и верить расширению тут нельзя), остальное — по расширению имени.
 * Так снимок из буфера без имени всё равно опознаётся как картинка.
 */
export async function storeBugFile(
  actorId: number, reportId: number, body: Buffer, rawName?: string
): Promise<BugFile> {
  const acc = await accountId();
  const report = (await pool.query(
    'SELECT id FROM bug_reports WHERE id = $1 AND account_id = $2', [reportId, acc]
  )).rows[0];
  if (!report) throw httpError(404, 'Репорт не найден');
  if (!Buffer.isBuffer(body) || body.length === 0) throw httpError(400, 'Пустое тело запроса');
  if (body.length > BUG_FILE_MAX_BYTES) {
    throw httpError(413, t('Файл больше {v0} МБ — такой не примем', { v0: Math.round(BUG_FILE_MAX_BYTES / 1024 / 1024) }));
  }

  const imageMime = sniffImageMime(body);
  const videoMime = imageMime ? null : sniffVideoMime(body);
  const filename = safeAttachmentName(rawName || (videoMime ? 'screen-recording.webm' : undefined));
  const mime = imageMime ?? videoMime ?? attachmentMime(filename);
  const stored = await putFile(body);

  /*
   * Счёт проверяем ПОСЛЕ хеширования: тот же файл, отправленный повторно,
   * занимает прежнюю строку (ON CONFLICT ниже) и упираться в потолок не
   * должен — иначе человек, нажавший «приложить» дважды, получал бы отказ на
   * файл, который у него уже приложен.
   */
  const { rows: [counts] } = await pool.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE sha256 = $2)::int AS same
       FROM bug_report_files WHERE report_id = $1 AND account_id = $3`,
    [reportId, stored.sha256, acc]
  );
  const { total, same } = counts as { total: number; same: number };
  if (same === 0 && total >= BUG_FILES_PER_REPORT) {
    throw httpError(
      400,
      `К репорту уже приложено ${BUG_FILES_PER_REPORT} файлов — больше не примем. `
      + 'Удалите лишние или заведите отдельный репорт.'
    );
  }

  // Тот же файл, приложенный дважды, — одна строка: человек часто жмёт
  // «приложить» повторно, не увидев, что первый раз уже прошёл.
  const row = (await pool.query(
    `INSERT INTO bug_report_files
       (account_id, report_id, filename, mime_type, size_bytes, storage_key, sha256, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (report_id, sha256) DO UPDATE SET filename = EXCLUDED.filename
     RETURNING id, report_id AS "reportId", filename, mime_type AS mime,
               size_bytes AS size, created_at AS "createdAt"`,
    [acc, reportId, filename, mime, stored.size, stored.storageKey, stored.sha256, actorId]
  )).rows[0] as Record<string, unknown>;

  const saved = toBugFile({ ...row, authorName: null });
  await mirrorBugFileToLinkedTask(acc, reportId, actorId, {
    fileId: saved.id,
    filename: saved.filename,
    mime: saved.mime,
    size: stored.size,
    storageKey: stored.storageKey,
    sha256: stored.sha256,
  });
  return saved;
}

/** Привязывает вложение репорта к связанной задаче в «Разборе» без дублирования файла на диске (#349). */
export async function mirrorBugFileToLinkedTask(
  acc: number,
  reportId: number,
  actorId: number,
  meta: { fileId: number; filename: string; mime: string; size: number; storageKey: string; sha256: string },
): Promise<void> {
  const diagRow = (await pool.query(
    `SELECT diagnostics->>'taskId' AS "taskId" FROM bug_reports WHERE id = $1 AND account_id = $2`,
    [reportId, acc],
  )).rows[0] as { taskId?: string | null } | undefined;
  const taskId = Number(diagRow?.taskId ?? 0);
  if (!Number.isInteger(taskId) || taskId <= 0) return;
  await pool.query(
    `INSERT INTO record_attachments
       (account_id, record_id, filename, mime_type, size_bytes, storage_key, sha256, source, external_id, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'bug_report', $8, $9)
     ON CONFLICT (record_id, source, external_id) WHERE external_id IS NOT NULL DO NOTHING`,
    [acc, taskId, meta.filename, meta.mime, meta.size, meta.storageKey, meta.sha256, `bug_file:${meta.fileId}`, actorId],
  );
}

/** Сохраняет автоскриншот (data URL) во вложения связанной задачи в «Разборе» (#349). */
export async function mirrorBugScreenshotToTask(
  acc: number,
  taskId: number,
  reportId: number,
  actorId: number,
  screenshotDataUrl: string,
): Promise<void> {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/s.exec(screenshotDataUrl);
  if (!match) return;
  const buf = Buffer.from(match[2]!, 'base64');
  if (buf.length === 0 || buf.length > BUG_FILE_MAX_BYTES) return;
  const mime = sniffImageMime(buf);
  if (!mime) return;
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const stored = await putFile(buf);
  await pool.query(
    `INSERT INTO record_attachments
       (account_id, record_id, filename, mime_type, size_bytes, storage_key, sha256, source, external_id, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'bug_report', $8, $9)
     ON CONFLICT (record_id, source, external_id) WHERE external_id IS NOT NULL DO NOTHING`,
    [acc, taskId, `bug-report-${reportId}.${ext}`, mime, stored.size, stored.storageKey, stored.sha256, `bug_screenshot:${reportId}`, actorId],
  );
}

/**
 * Убрать вложение из репорта.
 *
 * Нужно ровно потому, что вложений не больше десяти: без удаления потолок стал
 * бы тупиком — приложил лишний снимок, и репорт закрыт для новых навсегда.
 *
 * С диска содержимое уходит, только если на него не осталось ссылок: один и
 * тот же файл делится между репортами, записями и статьями (dropUnreferenced).
 */
export async function deleteBugFile(reportId: number, fileId: number): Promise<boolean> {
  const acc = await accountId();
  const row = (await pool.query(
    `DELETE FROM bug_report_files
      WHERE id = $1 AND report_id = $2 AND account_id = $3
      RETURNING storage_key AS "storageKey"`,
    [fileId, reportId, acc]
  )).rows[0] as { storageKey: string } | undefined;
  if (!row) return false;
  await dropUnreferenced([row.storageKey]);
  return true;
}

export interface ServableBugFile {
  filename: string;
  mimeType: string;
  storageKey: string;
  isImage: boolean;
  isVideo: boolean;
}

/** Вложение для отдачи. null — нет такого в этом репорте либо файла нет на диске. */
export async function resolveBugFile(
  reportId: number, fileId: number
): Promise<ServableBugFile | null> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT filename, mime_type AS "mimeType", storage_key AS "storageKey"
       FROM bug_report_files
      WHERE id = $1 AND report_id = $2 AND account_id = $3`,
    [fileId, reportId, acc]
  )).rows[0] as { filename: string; mimeType: string | null; storageKey: string } | undefined;
  if (!row || !(await fileExists(row.storageKey))) return null;
  const mimeType = row.mimeType ?? 'application/octet-stream';
  return {
    filename: row.filename,
    mimeType,
    storageKey: row.storageKey,
    isImage: mimeType.startsWith('image/'),
    isVideo: mimeType === 'video/webm',
  };
}
