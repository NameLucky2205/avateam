// Идентификатор вложения стабилен. Старые ссылки и файлы комментариев указывают на версию 1.
import { pool } from '../db.js';
import { getRecord, recordVisibleTo, type Viewer } from '../records.js';
import { canManageAttachment } from './record-attachments.js';
import { attachmentReadSql, canReadAttachment } from './attachment-visibility.js';

export interface VersionRow {
  id: number;
  recordId: number;
  version: number;
  source: string | null;
  uploadedBy: number | null;
  versionBy: number | null;
  uploadedByName: string | null;
  filename: string;
  size: number;
  mimeType: string | null;
  createdAt: string;
  storageKey: string | null;
  sha256: string | null;
  extracted: unknown;
  isDraft: boolean;
  isHidden: boolean;
}

function missing(): never {
  throw Object.assign(new Error('Файл не найден'), { status: 404 });
}

interface Selection {
  attachmentId?: number;
  recordId?: number;
  version: number | 'latest' | 'history';
  includeDrafts?: boolean;
}

async function selectVersions(viewer: Viewer, selection: Selection): Promise<VersionRow[]> {
  const { recordId, attachmentId, version, includeDrafts } = selection;
  if (recordId == null && attachmentId == null) missing();
  const args: unknown[] = [];
  const visibility = { includeDrafts };
  const scope = attachmentReadSql(viewer, args, 'a', visibility);
  const record = recordId != null ? ` AND a.record_id=$${args.push(recordId)}` : '';
  const file = attachmentId != null ? ` AND a.id=$${args.push(attachmentId)}` : '';
  const number = typeof version === 'number' ? ` AND f.version_no=$${args.push(version)}` : '';
  const { rows } = await pool.query<VersionRow>(
    `SELECT a.id, a.record_id AS "recordId", a.source, a.is_hidden AS "isHidden", a.is_draft AS "isDraft",
            a.uploaded_by AS "uploadedBy", f.uploaded_by AS "versionBy", f.version_no AS version,
            f.filename, f.mime_type AS "mimeType", f.size_bytes AS size, f.created_at AS "createdAt",
            f.storage_key AS "storageKey", f.sha256, CASE WHEN f.version_no=1 THEN a.extracted END AS extracted,
            NULLIF(btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), '') AS "uploadedByName"
       FROM record_attachments a
       JOIN records r ON r.id=a.record_id AND r.account_id=a.account_id AND r.deleted_at IS NULL
       JOIN LATERAL (
         SELECT 1 AS version_no, a.filename, a.mime_type, a.size_bytes, a.created_at, a.storage_key, a.sha256, a.uploaded_by
         UNION ALL
         SELECT v.version_no, v.filename, v.mime_type, v.size_bytes, v.created_at, v.storage_key, v.sha256, v.uploaded_by
           FROM record_attachment_versions v WHERE v.account_id=a.account_id AND v.attachment_id=a.id
         ${version === 'latest' ? 'ORDER BY version_no DESC LIMIT 1' : ''}
       ) f ON true
       LEFT JOIN users u ON u.id=f.uploaded_by
      WHERE true ${scope} ${record} ${file} ${number}
      ORDER BY a.id, f.version_no DESC`, args);
  return rows.filter(row => canReadAttachment(row, viewer, visibility));
}

export async function listAttachmentFiles(
  recordId: number, viewer: Viewer,
  selection: { latest?: boolean; attachmentId?: number } = {},
) {
  const record = await getRecord(recordId, viewer);
  if (!record) missing();
  const rows = await selectVersions(viewer, {
    recordId, attachmentId: selection.attachmentId,
    version: selection.attachmentId != null ? 'history' : selection.latest ? 'latest' : 1,
    includeDrafts: false,
  });
  if (selection.attachmentId != null && !rows.length) missing();
  return rows.map(({ storageKey, ...row }) => ({
    ...row, hasContent: !!storageKey,
    canRevise: !!storageKey && !row.isDraft && record.rights?.edit === true && canManageAttachment(row, viewer),
  }));
}

/** Только серверу. Ключ хранения не включаем в ответы с метаданными. */
export async function getAttachmentVersion(
  attachmentId: number, version: number, viewer: Viewer, recordId?: number,
): Promise<VersionRow & { storageKey: string }> {
  if (!Number.isSafeInteger(version) || version < 1 || version > 2147483647) missing();
  const [row] = await selectVersions(viewer, { recordId, attachmentId, version });
  if (!row?.storageKey || !(await recordVisibleTo(row.recordId, viewer))) missing();
  return { ...row, storageKey: row.storageKey };
}
