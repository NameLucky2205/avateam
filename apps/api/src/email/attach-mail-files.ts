import type { Db } from '../db.js';

/** Картинка в теле письма меньше этого — логотип или значок подписи, а не скриншот клиента. */
const INLINE_ICON_MAX_BYTES = 15 * 1024;

interface CopiedFile { id: number | string; filename: string; size: number | string | null }

/**
 * Вложения письма → вложения обращения (record_attachments, source='email'),
 * и их список — в сообщение ленты, как у файлов из мессенджеров (payload.files).
 *
 * Было (аудит 16.10.2026): обращение из письма получало только текст —
 * скриншот ошибки или выгрузку клиент присылал, а оператор в обращении их не
 * видел и шёл искать письмо в чужом ящике. Содержимое не копируется: запись
 * ссылается на тот же файл хранилища (storage_key), сборщик мусора (files/gc.ts)
 * учитывает обе таблицы. Повтор не плодит дублей (external_id = id вложения).
 */
export async function attachMailFiles(c: Db, acc: number, recordId: number, actionId: number, mailId: number): Promise<number> {
  const rows = (await c.query(
    `INSERT INTO record_attachments
       (account_id, record_id, filename, mime_type, size_bytes, storage_key, sha256, source, external_id,
        source_email_attachment_id)
     SELECT $1, $2, ea.filename, ea.mime_type, ea.size_bytes, ea.storage_key, ea.sha256, 'email', ea.id::text, ea.id
       FROM email_attachments ea JOIN email_messages m ON m.id = ea.message_id AND m.account_id = $1
      WHERE ea.message_id = $3 AND ea.storage_key IS NOT NULL
        -- COALESCE: NULL под NOT выбросил бы и обычное вложение без типа.
        AND NOT (ea.content_id IS NOT NULL AND COALESCE(ea.mime_type, '') LIKE 'image/%'
                 AND COALESCE(ea.size_bytes, 0) < $4)
      ORDER BY ea.id
     ON CONFLICT (record_id, source, external_id) WHERE external_id IS NOT NULL DO UPDATE SET filename = EXCLUDED.filename
     RETURNING id, filename, size_bytes AS size`,
    [acc, recordId, mailId, INLINE_ICON_MAX_BYTES])).rows as CopiedFile[];
  if (!rows.length) return 0;
  const files = rows.map((r) => ({ id: Number(r.id), name: r.filename, size: r.size == null ? null : Number(r.size) }))
    .sort((a, b) => a.id - b.id)
    .map((f) => ({ kind: 'file', name: f.name, ...(f.size != null ? { size: f.size } : {}), attachmentId: f.id }));
  await c.query(`UPDATE record_actions SET payload = payload || jsonb_build_object('files', $2::jsonb) WHERE id = $1 AND record_id = $3`,
    [actionId, JSON.stringify(files), recordId]);
  return files.length;
}
