import { z } from 'zod';
import { pool } from '../db.js';
import { getRecord } from '../records/read.js';
import type { Viewer } from '../records/scope.js';
import { getAttachmentVersion } from './attachment-versions.js';

export const imagePointSchema = z.object({
  attachmentId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  version: z.number().int().positive().max(2147483647),
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
}).strict();

export type ImagePoint = z.infer<typeof imagePointSchema>;

export async function visibleImage(recordId: number, ref: Pick<ImagePoint, 'attachmentId' | 'version'>, viewer: Viewer) {
  const file = await getAttachmentVersion(ref.attachmentId, ref.version, viewer, recordId);
  if (file.isDraft || file.recordId !== recordId || file.version !== ref.version || file.id !== ref.attachmentId
      || !/^image\/(png|jpeg|webp|gif|bmp|avif)$/i.test(file.mimeType?.split(';')[0]?.trim() ?? '')) {
    throw Object.assign(new Error('Изображение не найдено'), { status: 404 });
  }
  return file;
}

/** Координаты хранятся в самом комментарии, поэтому правки текста и мягкое удаление сразу видны в превью. */
export async function listImageComments(recordId: number, ref: Pick<ImagePoint, 'attachmentId' | 'version'>, viewer: Viewer) {
  const file = await visibleImage(recordId, ref, viewer);
  const record = await getRecord(recordId, viewer);
  if (!record) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  const result = await pool.query(
    `SELECT a.id, a.text, a.is_hidden AS "isHidden", a.payload->'imagePoint' AS point,
            coalesce(nullif(btrim(concat_ws(' ',u.name,u.surname)),''), u.login) AS author
       FROM record_actions a
       JOIN records r ON r.id=a.record_id AND r.deleted_at IS NULL
       LEFT JOIN users u ON u.id=a.author_id
      WHERE a.record_id=$1 AND a.type='comment' AND NOT a.is_deleted
        AND (NOT a.is_hidden OR $4::boolean)
        AND a.payload->'imagePoint'->>'attachmentId'=$2
        AND a.payload->'imagePoint'->>'version'=$3
      ORDER BY a.id`,
    [recordId, String(ref.attachmentId), String(ref.version), viewer.isStaff === true],
  );
  return { canComment: record.rights?.comment === true, internal: file.isHidden, comments: result.rows };
}
