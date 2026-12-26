import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';

export type MailboxAuditEvent =
  | 'mailbox_mirror_sources' | 'mailbox_mirror_list'
  | 'mailbox_mirror_added' | 'mailbox_mirror_removed'
  | 'mailbox_mirror_folder' | 'mailbox_mirror_search'
  | 'mailbox_mirror_opened' | 'mailbox_mirror_attachment' | 'mailbox_mirror_read_marked'
  | 'mailbox_mirror_connected' | 'mailbox_team_feed'
  // Изменения почты ИИ-агентом по MCP-ключу (mcp/mail-tools.ts): кто, что и
  // над сколькими письмами — без тем, адресов и текста.
  | 'mail_agent_update' | 'mail_agent_rule_created' | 'mail_agent_rule_updated'
  | 'mail_agent_rule_deleted' | 'mail_agent_rule_applied';

export interface MailboxAuditContext {
  login?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}
interface MailboxAuditTarget {
  sourceId?: number;
  mirrorId?: number;
  messageId?: number;
  attachmentId?: number;
  folder?: string;
  sourceIds?: number[];
  read?: boolean;
  teamFeed?: boolean;
  action?: string;
  count?: number;
  messageIds?: number[];
  ruleId?: number;
  labelId?: number;
  category?: string;
  via?: 'mcp';
}

/**
 * Привилегированное чтение выдаётся только после записи аудита. Секреты,
 * адреса, тему, текст письма и поисковую строку в журнал не копируем.
 * source/owner — снимок идентификаторов, без FK на удаляемый просмотр.
 */
export async function auditMailboxAccess(
  viewerId: number, event: MailboxAuditEvent, target: MailboxAuditTarget,
  context: MailboxAuditContext = {}, db: Db = pool,
): Promise<void> {
  const acc = await accountId();
  try {
    const result = await db.query(
      `INSERT INTO auth_audit(account_id,login,ip,event,user_agent,details)
       SELECT $1,$2,$3,$4,$5,$6::jsonb || CASE WHEN s.id IS NULL THEN '{}'::jsonb
         ELSE jsonb_build_object('sourceId',s.id,'ownerId',s.user_id) END
       FROM (SELECT 1) anchor
       LEFT JOIN email_imap_accounts s ON s.account_id=$1 AND s.id=$7
       WHERE $7::bigint IS NULL OR s.id IS NOT NULL
       RETURNING id`,
      [acc, context.login ?? null, context.ip || null, event, context.userAgent?.slice(0,1024) ?? null,
       JSON.stringify({ ...target, viewerId }), target.sourceId ?? null],
    );
    if (result.rows.length === 0) throw new Error('Источник аудита недоступен');
  } catch {
    // В отличие от best-effort аудита попыток входа, чужую переписку без
    // журнала не отдаём. Для изменений caller использует одну транзакцию.
    throw Object.assign(new Error('Журнал доступа к почте временно недоступен. Повторите позже.'), { status:503 });
  }
}
