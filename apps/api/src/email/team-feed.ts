/**
 * Отметка «Рабочий ящик» у подключения почты (0279, GitLab #293).
 *
 * Отмеченный ящик отдаёт переписку с клиентами в ленту контрагента — всем, кому
 * видна запись контрагента (crm/team-mail.ts). Решение принимает владелец ящика
 * (это его почта) или администратор (ящик компании подключён у сотрудника).
 * Каждая смена пишется в журнал доступа к почте: кто, чей ящик, что включил.
 */
import { tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Role } from '../auth/sessions.js';
import { auditMailboxAccess, type MailboxAuditContext } from './mailbox-audit.js';

export interface TeamFeedActor { userId: number; role: Role; isStaff?: boolean }

/** Кто вправе менять отметку: владелец ящика или администратор-сотрудник. */
export function mayChangeTeamFeed(actor: TeamFeedActor, boxOwnerId: number): boolean {
  if (actor.isStaff === false) return false;
  return actor.userId === boxOwnerId || actor.role === 'owner' || actor.role === 'admin';
}

export async function setMailboxTeamFeed(
  actor: TeamFeedActor, imapAccountId: number, teamFeed: boolean, audit: MailboxAuditContext = {},
  /** Готовая транзакция вызывающего; без неё отметка и запись журнала идут своей. */
  outer?: Db,
): Promise<{ id: number; teamFeed: boolean }> {
  const acc = await accountId();
  const change = async (db: Db): Promise<{ id: number; teamFeed: boolean }> => {
    const box = (await db.query(
      'SELECT user_id AS "userId" FROM email_imap_accounts WHERE id=$1 AND account_id=$2 FOR UPDATE',
      [imapAccountId, acc],
    )).rows[0] as { userId: number | string } | undefined;
    // Чужой ящик не отличаем от несуществующего: перебор номеров не должен
    // показывать, у кого сколько подключений.
    if (!box || !mayChangeTeamFeed(actor, Number(box.userId))) {
      throw Object.assign(new Error('Ящик не найден'), { status: 404 });
    }
    await db.query('UPDATE email_imap_accounts SET team_feed=$3 WHERE id=$1 AND account_id=$2', [imapAccountId, acc, teamFeed]);
    await auditMailboxAccess(actor.userId, 'mailbox_team_feed', { sourceId: imapAccountId, teamFeed }, audit, db);
    return { id: imapAccountId, teamFeed };
  };
  return outer ? change(outer) : tx(change);
}
