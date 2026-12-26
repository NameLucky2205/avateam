import { pool, tx, runWithAccount } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Role } from '../auth/sessions.js';
import { hasPermissionRole, runWithPermissionRole } from '../permission-context.js';
import { scopeCond } from './mail-scope-sql.js';
import { auditMailboxAccess, type MailboxAuditContext } from './mailbox-audit.js';

export interface MirrorViewer { userId: number; role: Role; isStaff?: boolean; }
export interface MirrorSource {
  id: number; email: string; owner: string; enabled: boolean; lastSyncAt: string | null;
}
export interface MailboxMirror extends MirrorSource { sourceId: number; }
interface SourceRow extends MirrorSource { mailboxId: number | null; }
export const MIRROR_FOLDERS = ['inbox', 'sent', 'drafts', 'archive', 'trash', 'outbox', 'spam'] as const;
export type MirrorFolder = typeof MIRROR_FOLDERS[number];
export interface MirrorMessage {
  id: number; folder: string; subject: string; fromName: string | null; fromEmail: string;
  to: unknown; date: string; preview: string; unread: boolean;
}

/** Отдельный путь: обычная личная почта не получает расширенных прав. */
export async function assertMirrorAdmin(viewer: MirrorViewer): Promise<void> {
  const deny = (): never => { throw Object.assign(new Error('Просмотр ящиков доступен только администраторам без ограничивающей роли'), { status: 403 }); };
  if ((viewer.role !== 'owner' && viewer.role !== 'admin') || viewer.isStaff === false) deny();
  // Модель вызывают и напрямую: нельзя полагаться на наличие HTTP-контекста роли.
  await runWithAccount(await accountId(), () => runWithPermissionRole(viewer.userId, async () => {
    const user = (await pool.query<{ role: Role; isStaff: boolean }>(
      'SELECT role,is_staff AS "isStaff" FROM users WHERE account_id=$1 AND id=$2',
      [await accountId(), viewer.userId],
    )).rows[0];
    if (!user?.isStaff || (user.role !== 'owner' && user.role !== 'admin') || (user.role !== 'owner' && hasPermissionRole())) deny();
  }));
}
// Старые IMAP-подключения оставляют mailbox_id=NULL: приём кладёт письма
// в первый личный ящик владельца (imap-ingest.resolveMailboxId). Используем
// ровно тот же выбор, без создания ящика или изменения исходного подключения.
const MAILBOX_JOIN = `LEFT JOIN LATERAL (
    SELECT mb.id FROM email_mailboxes mb
    WHERE mb.account_id=s.account_id AND mb.user_id=s.user_id
      AND (s.mailbox_id IS NULL OR mb.id=s.mailbox_id)
    ORDER BY mb.id LIMIT 1
  ) b ON TRUE`;
const VALID_SOURCE = '(s.mailbox_id IS NULL OR b.id IS NOT NULL)';
const SOURCE_FROM = `FROM email_imap_accounts s ${MAILBOX_JOIN}
  JOIN users u ON u.id=s.user_id`;
const SOURCE_FIELDS = `s.id, s.imap_user AS email,
  trim(concat_ws(' ',u.name,u.surname)) AS owner, s.enabled, s.last_sync_at AS "lastSyncAt"`;

export async function listMirrorSources(viewer: MirrorViewer, audit?: MailboxAuditContext): Promise<MirrorSource[]> {
  await assertMirrorAdmin(viewer);
  const rows = (await pool.query(`SELECT ${SOURCE_FIELDS} ${SOURCE_FROM}
    WHERE s.account_id=$1 AND ${VALID_SOURCE} ORDER BY lower(s.imap_user), s.id`, [await accountId()])).rows;
  await auditMailboxAccess(viewer.userId,'mailbox_mirror_sources',{ sourceIds:rows.map(r => Number(r.id)) },audit);
  return rows;
}
export async function listMailboxMirrors(viewer: MirrorViewer, audit?: MailboxAuditContext): Promise<MailboxMirror[]> {
  await assertMirrorAdmin(viewer);
  const rows = (await pool.query(`SELECT v.id, s.id AS "sourceId", s.imap_user AS email,
      trim(concat_ws(' ',u.name,u.surname)) AS owner, s.enabled, s.last_sync_at AS "lastSyncAt"
    FROM email_mailbox_mirrors v
    JOIN email_imap_accounts s ON s.id=v.source_id AND s.account_id=v.account_id
    ${MAILBOX_JOIN}
    JOIN users u ON u.id=s.user_id
    WHERE v.account_id=$1 AND v.viewer_id=$2 AND ${VALID_SOURCE} ORDER BY lower(s.imap_user), v.id`,
  [await accountId(), viewer.userId])).rows;
  await auditMailboxAccess(viewer.userId,'mailbox_mirror_list',{ sourceIds:rows.map(r => Number(r.sourceId)) },audit);
  return rows;
}
export async function addMailboxMirror(viewer: MirrorViewer, sourceId: number, audit?: MailboxAuditContext): Promise<{ id: number }> {
  await assertMirrorAdmin(viewer);
  // INSERT SELECT не позволяет подписаться на ящик другого арендатора даже
  // при подмене sourceId. Повтор добавления возвращает прежний просмотр.
  return tx(async db => {
    const row = (await db.query(`INSERT INTO email_mailbox_mirrors(account_id,viewer_id,source_id)
      SELECT s.account_id,$2,s.id ${SOURCE_FROM} WHERE s.account_id=$1 AND s.id=$3 AND ${VALID_SOURCE}
      ON CONFLICT (account_id,viewer_id,source_id) DO UPDATE SET source_id=EXCLUDED.source_id
      RETURNING id`, [await accountId(), viewer.userId, sourceId])).rows[0] as { id: number } | undefined;
    if (!row) throw Object.assign(new Error('Подключённый ящик не найден'), { status: 404 });
    await auditMailboxAccess(viewer.userId,'mailbox_mirror_added',{ sourceId,mirrorId:Number(row.id) },audit,db);
    return row;
  });
}
export async function removeMailboxMirror(viewer: MirrorViewer, id: number, audit?: MailboxAuditContext): Promise<void> {
  await assertMirrorAdmin(viewer);
  await tx(async db => {
    const row = (await db.query('DELETE FROM email_mailbox_mirrors WHERE account_id=$1 AND viewer_id=$2 AND id=$3 RETURNING source_id AS "sourceId"',
      [await accountId(), viewer.userId, id])).rows[0];
    if (row) await auditMailboxAccess(viewer.userId,'mailbox_mirror_removed',{ sourceId:Number(row.sourceId),mirrorId:id },audit,db);
  });
}
async function mirrorSource(viewer: MirrorViewer, id: number): Promise<SourceRow> {
  await assertMirrorAdmin(viewer);
  const row = (await pool.query(`SELECT ${SOURCE_FIELDS}, b.id AS "mailboxId" ${SOURCE_FROM}
    JOIN email_mailbox_mirrors v ON v.source_id=s.id AND v.account_id=s.account_id
    WHERE v.account_id=$1 AND v.viewer_id=$2 AND v.id=$3 AND ${VALID_SOURCE}`,
  [await accountId(), viewer.userId, id])).rows[0] as SourceRow | undefined;
  if (!row) throw Object.assign(new Error('Просмотр ящика не найден'), { status: 404 });
  return row;
}
async function messageScope(viewer: MirrorViewer, id: number): Promise<{ params: unknown[]; where: string; sourceId: number }> {
  const source = await mirrorSource(viewer, id);
  const params: unknown[] = [await accountId(), source.mailboxId];
  const box = scopeCond(params, { kind: 'box', id: source.id, email: source.email.toLowerCase() });
  return { params, where: `m.account_id=$1 AND m.mailbox_id=$2 AND ${box}`,sourceId:Number(source.id) };
}

export async function mirrorMessages(viewer: MirrorViewer, id: number,
  input: { folder: MirrorFolder; q?: string; before?: { date: string; id: number } },
  audit?: MailboxAuditContext,
): Promise<{ messages: MirrorMessage[]; hasMore: boolean }> {
  const { params, where,sourceId } = await messageScope(viewer, id);
  params.push(id, input.folder);
  let condition = `${where} AND m.folder=$6`;
  if (input.q) {
    params.push('%' + input.q.replace(/[\\%_]/g, '\\$&') + '%');
    condition += ` AND (m.subject ILIKE $${params.length} OR m.from_email ILIKE $${params.length}
      OR m.body_text ILIKE $${params.length})`;
  }
  if (input.before) {
    params.push(input.before.date, input.before.id);
    condition += ` AND (COALESCE(m.sent_at,m.created_at),m.id)<($${params.length-1}::timestamptz,$${params.length}::bigint)`;
  }
  const messages = (await pool.query(`SELECT m.id,m.folder,m.subject,m.from_name AS "fromName",
      m.from_email AS "fromEmail",m.to_addrs AS "to",COALESCE(m.sent_at,m.created_at) AS date,
      left(m.body_text,200) AS preview,NOT COALESCE(r.is_read,FALSE) AS unread
    FROM email_messages m LEFT JOIN email_mailbox_mirror_reads r ON r.message_id=m.id AND r.mirror_id=$5
    WHERE ${condition} ORDER BY COALESCE(m.sent_at,m.created_at) DESC,m.id DESC LIMIT 51`, params)).rows;
  await auditMailboxAccess(viewer.userId,input.q ? 'mailbox_mirror_search' : 'mailbox_mirror_folder',
    { sourceId,mirrorId:id,folder:input.folder },audit);
  return { messages: messages.slice(0,50), hasMore: messages.length > 50 };
}
export async function mirrorMessage(viewer: MirrorViewer, id: number, messageId: number, audit?: MailboxAuditContext): Promise<MirrorMessage & {
  bodyText: string; bodyHtml: string | null;
  attachments: { id: number; filename: string; size: number }[];
}> {
  const { params, where,sourceId } = await messageScope(viewer, id);
  params.push(id, messageId);
  const row = (await pool.query(`SELECT m.id,m.folder,m.subject,m.from_name AS "fromName",
      m.from_email AS "fromEmail",m.to_addrs AS "to",COALESCE(m.sent_at,m.created_at) AS date,
      m.body_text AS "bodyText",m.body_html AS "bodyHtml",NOT COALESCE(r.is_read,FALSE) AS unread
    FROM email_messages m LEFT JOIN email_mailbox_mirror_reads r ON r.message_id=m.id AND r.mirror_id=$5
    WHERE ${where} AND m.id=$6`, params)).rows[0];
  if (!row) throw Object.assign(new Error('Письмо не найдено'), { status: 404 });
  const attachments = (await pool.query(`SELECT id,filename,COALESCE(size_bytes,0) AS size
    FROM email_attachments WHERE message_id=$1 ORDER BY id`, [messageId])).rows;
  await auditMailboxAccess(viewer.userId,'mailbox_mirror_opened',{ sourceId,mirrorId:id,messageId },audit);
  return { ...row, attachments };
}
export async function setMirrorRead(viewer: MirrorViewer, id: number, messageId: number, read: boolean, audit?: MailboxAuditContext): Promise<void> {
  const { params, where,sourceId } = await messageScope(viewer, id);
  params.push(id, messageId, read);
  // Никогда не меняем email_messages.is_read и не вызываем IMAP/SMTP.
  await tx(async db => {
    const result = await db.query(`INSERT INTO email_mailbox_mirror_reads(mirror_id,message_id,is_read)
      SELECT $5,m.id,$7 FROM email_messages m WHERE ${where} AND m.id=$6
      ON CONFLICT (mirror_id,message_id) DO UPDATE SET is_read=EXCLUDED.is_read RETURNING message_id`, params);
    if (!result.rows.length) throw Object.assign(new Error('Письмо не найдено'), { status: 404 });
    await auditMailboxAccess(viewer.userId,'mailbox_mirror_read_marked',{ sourceId,mirrorId:id,messageId,read },audit,db);
  });
}
export async function mirrorAttachment(viewer: MirrorViewer, id: number, messageId: number, attachmentId: number, audit?: MailboxAuditContext): Promise<{
  filename: string; mimeType: string | null; storageKey: string | null;
}> {
  const { params, where,sourceId } = await messageScope(viewer, id);
  params.push(messageId, attachmentId);
  const row = (await pool.query(`SELECT a.filename,a.mime_type AS "mimeType",a.storage_key AS "storageKey"
    FROM email_attachments a JOIN email_messages m ON m.id=a.message_id
    WHERE ${where} AND m.id=$5 AND a.id=$6`, params)).rows[0];
  if (!row) throw Object.assign(new Error('Вложение не найдено'), { status: 404 });
  await auditMailboxAccess(viewer.userId,'mailbox_mirror_attachment',{ sourceId,mirrorId:id,messageId,attachmentId },audit);
  return row;
}

/** Счётчики папок просматриваемого ящика: всего и непрочитанных глазами смотрящего. */
export async function mirrorFolderCounts(viewer: MirrorViewer, id: number, audit?: MailboxAuditContext): Promise<{
  folder: MirrorFolder; total: number; unread: number;
}[]> {
  const { params, where, sourceId } = await messageScope(viewer, id);
  params.push(id);
  const rows = (await pool.query(`SELECT m.folder, count(*)::int AS total,
      count(*) FILTER (WHERE NOT COALESCE(r.is_read,FALSE))::int AS unread
    FROM email_messages m LEFT JOIN email_mailbox_mirror_reads r ON r.message_id=m.id AND r.mirror_id=$5
    WHERE ${where} GROUP BY m.folder`, params)).rows as { folder: string; total: number; unread: number }[];
  await auditMailboxAccess(viewer.userId, 'mailbox_mirror_folder', { sourceId, mirrorId: id }, audit);
  const byFolder = new Map(rows.map((r) => [r.folder, r]));
  return MIRROR_FOLDERS.map((folder) => ({
    folder, total: byFolder.get(folder)?.total ?? 0, unread: byFolder.get(folder)?.unread ?? 0,
  }));
}
