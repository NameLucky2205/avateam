/** Файлы комментария остаются вложениями записи и скачиваются с её правами. */
interface AttachmentQuery {
  query(text: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export interface CommentAttachmentFile {
  kind: 'file' | 'photo';
  name: string;
  size: number;
  attachmentId: number;
}

export function normalizeCommentAttachmentIds(raw: readonly number[] | undefined): number[] {
  if (!raw?.length) return [];
  if (raw.length > 20 || raw.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw Object.assign(new Error('К комментарию можно прикрепить до 20 файлов'), { status: 400 });
  }
  return [...new Set(raw)];
}

/** Не разрешаем подставить файл другой записи/аккаунта или файл без содержимого. */
export async function commentAttachmentFiles(
  db: AttachmentQuery, accountId: number, recordId: number, raw: readonly number[] | undefined,
  options: { actorId: number; isHidden: boolean },
): Promise<CommentAttachmentFile[]> {
  const ids = normalizeCommentAttachmentIds(raw);
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT a.id, a.filename, a.mime_type, a.size_bytes, a.is_hidden AS "isHidden", a.is_draft AS "isDraft", a.uploaded_by AS "uploadedBy"
       FROM record_attachments a JOIN records r ON r.id = a.record_id
      WHERE a.id = ANY($1::int[]) AND a.record_id = $2 AND r.account_id = $3
        AND r.deleted_at IS NULL AND a.storage_key IS NOT NULL FOR UPDATE OF a`,
    [ids, recordId, accountId],
  );
  if (rows.length !== ids.length) {
    throw Object.assign(new Error('Один из файлов недоступен. Прикрепите его заново к этой записи'), { status: 400 });
  }
  for (const row of rows) {
    const own = Number(row.uploadedBy) === options.actorId;
    if ((row.isDraft === true && !own)
      || (row.isHidden === true && row.isDraft !== true && (!own || !options.isHidden))
      || (row.isHidden !== true && row.isDraft !== true && options.isHidden)) {
      throw Object.assign(new Error('Этот файл нельзя прикрепить к комментарию. Загрузите его заново'), { status: 403 });
    }
  }
  const drafts = rows.filter((row) => row.isDraft === true);
  if (drafts.length) {
    await db.query(`UPDATE record_attachments SET is_hidden=$3,is_draft=false
      WHERE id=ANY($1::bigint[]) AND record_id=$2 AND account_id=$4`,
    [drafts.map((row) => Number(row.id)), recordId, options.isHidden, accountId]);
    for (const draft of drafts) {
      await db.query(`INSERT INTO record_actions(record_id,author_id,type,text,payload,is_hidden)
        VALUES($1,$2,'system',$3,$4::jsonb,$5)`,
      [recordId, options.actorId, `приложил файл «${String(draft.filename)}»`,
        JSON.stringify({ kind: 'attachment', action: 'added', attachmentId: draft.id }), options.isHidden]);
    }
  }
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  return ids.map((id) => {
    const row = byId.get(id)!;
    return {
      kind: String(row.mime_type).startsWith('image/') ? 'photo' : 'file',
      name: String(row.filename), size: Number(row.size_bytes), attachmentId: id,
    };
  });
}
