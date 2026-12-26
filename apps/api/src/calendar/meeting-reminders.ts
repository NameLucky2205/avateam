import { t } from '@avateam/shared';
import { tx } from '../db.js';
import { notifyMany } from '../notifications.js';
import { recordVisibleTo, type Viewer } from '../records.js';
import { fieldRuleCache } from '../permissions.js';

export const MEETING_REMINDER_DUE_SQL = `e.calendar_account_id IS NULL AND e.reminder_minutes IS NOT NULL AND NOT e.all_day
  AND e.start_at > now() AND e.start_at <= now() + interval '10080 minutes'
  AND e.start_at <= now() + make_interval(mins => e.reminder_minutes)
  AND e.reminded_start_at IS DISTINCT FROM e.start_at
  AND EXISTS (SELECT 1 FROM records r WHERE r.account_id=e.account_id AND r.id=e.crm_record_id
    AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL)`;

/** Интервал считается от актуального старта, независимо от способа переноса встречи. */
export async function sendMeetingReminder(account: number, id: number): Promise<void> {
  await tx(async db => {
    // Второй воркер проверит условие уже после получения блокировки.
    // Если создание уведомления не удалось, откатится и отметка отправки.
    const event = (await db.query(`UPDATE calendar_events e SET reminded_start_at=e.start_at
      WHERE e.id=$1 AND e.account_id=$2 AND ${MEETING_REMINDER_DUE_SQL}
      RETURNING e.crm_record_id AS crm_id,e.owner_user_id AS owner`, [id, account])).rows[0];
    if (!event) return;
    const users = (await db.query<Viewer & { typeId: number }>(`SELECT u.id AS "userId",u.role,u.is_staff AS "isStaff",r.object_type_id AS "typeId"
      FROM users u JOIN records r ON r.account_id=u.account_id AND r.id=$4
      WHERE u.account_id=$1 AND u.status='active' AND u.type='user' AND u.kind='staff'
        AND (u.id=$2 OR EXISTS (SELECT 1 FROM crm_meeting_participants p
          WHERE p.account_id=u.account_id AND p.meeting_id=$3 AND p.user_id=u.id AND p.response <> 'declined'))`,
    [account, event.owner, id, event.crm_id])).rows;
    const rules = fieldRuleCache('member');
    const recipients: number[] = [];
    for (const user of users) {
      if (user.role === 'member' && (await rules(user.typeId)).get('all_day')?.canView === false) continue;
      if (await recordVisibleTo(event.crm_id, user)) recipients.push(user.userId);
    }
    if (recipients.length) await notifyMany(account, recipients, 'reminder', t('Скоро начнётся встреча'), event.crm_id, db);
  });
}
