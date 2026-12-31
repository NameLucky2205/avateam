import { DEV_NOTIFICATION_TYPES, i18n, t } from '@avateam/shared';
import { bypassQuery, pool, runWithAccount } from './db.js';
import { sendTelegram } from './channels/telegram.js';
import { userTimezone } from './user-timezone.js';
import { digestDueAt } from './notification-policy.js';
import { log } from './logger.js';
import { runWithPermissionRole } from './permission-context.js';
import { recordReadScopeSql, type Viewer } from './records.js';

const logger = log('notification-digest');
const LABELS: Readonly<Record<string, string>> = {
  comment: i18n('Комментарии'), status: i18n('Смена статуса'), assigned: i18n('Назначения'),
  mention: i18n('Упоминания'), sla: i18n('Просрочки SLA'), reminder: i18n('Напоминания'), email: i18n('Письма'),
  kb_ack_requested: i18n('Ознакомление со статьёй БЗ'),
  kb_review_due: i18n('Проверка статьи БЗ'),
  kb_article_requested: i18n('Запрос статьи в БЗ'),
  kb_article_outdated: i18n('Статья БЗ устарела'),
  ...Object.fromEntries(DEV_NOTIFICATION_TYPES.map((item) => [item.type, item.label])),
};

/** Опрос — без RLS, чтение сводки и доставка — внутри аккаунта получателя. */
export async function notificationDigestTick(now = new Date()): Promise<void> {
  if (!process.env.TELEGRAM_BOT_TOKEN) return;
  const candidates = (await bypassQuery<{ accountId: number; userId: number }>(
    `SELECT p.account_id AS "accountId",p.user_id AS "userId" FROM notification_prefs p
       JOIN users u ON u.id=p.user_id AND u.account_id=p.account_id
      WHERE p.digest_enabled AND u.telegram_chat_id IS NOT NULL AND u.status='active'
      ORDER BY p.account_id,p.user_id`,
  )).rows;
  for (const candidate of candidates) {
    try {
      await runWithAccount(candidate.accountId, () => runWithPermissionRole(candidate.userId, async () => {
        const client = await pool.connect();
        let locked = false;
        try {
          // Сессионный lock не держит транзакцию на время внешнего запроса.
          locked = (await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(60768,$1::int) AS locked', [candidate.userId])).rows[0]?.locked ?? false;
          if (!locked) return;
          const prefs = (await client.query<{ time: string; days: number[]; last: Date | null; chatId: string; role: Viewer['role']; isStaff: boolean }>(
            `SELECT p.digest_time AS time,p.digest_days AS days,p.digest_last_sent_at AS last,u.telegram_chat_id AS "chatId",u.role,u.is_staff AS "isStaff"
               FROM notification_prefs p JOIN users u ON u.id=p.user_id AND u.account_id=p.account_id
              WHERE p.account_id=$1 AND p.user_id=$2 AND p.digest_enabled AND u.status='active' AND u.telegram_chat_id IS NOT NULL`,
            [candidate.accountId, candidate.userId],
          )).rows[0];
          if (!prefs) return;
          const dueAt = digestDueAt(now, await userTimezone(candidate.userId), prefs.time, prefs.days, prefs.last);
          if (!dueAt) return;
          const groupParams: unknown[] = [candidate.userId, prefs.last, dueAt];
          const scope = recordReadScopeSql({ userId: candidate.userId, role: prefs.role, isStaff: prefs.isStaff }, groupParams);
          const groups = (await client.query<{ type: string; count: number }>(
            `SELECT n.type,count(*)::int AS count FROM notifications n LEFT JOIN records r ON r.id=n.record_id
               JOIN notification_prefs p ON p.user_id=n.user_id AND p.account_id=n.account_id
              WHERE n.user_id=$1 AND n.read_at IS NULL AND n.created_at>COALESCE($2::timestamptz,now()-interval '7 days')
                AND n.created_at<=$3 AND (n.record_id IS NULL OR (r.id IS NOT NULL AND r.deleted_at IS NULL ${scope}))
                AND NOT n.type=ANY(p.muted_types) AND COALESCE((p.channels->n.type->>'telegram')::boolean,true)
              GROUP BY n.type ORDER BY count(*) DESC,n.type`,
            groupParams,
          )).rows;
          if (groups.length) {
            // Внешний канал получает счётчики, без названий записей и скрытых полей.
            const body = `${t('Сводка Team ERP')}\n${groups.map((group) => `${t(LABELS[group.type] ?? group.type)}: ${group.count}`).join('\n')}`;
            if (!await sendTelegram(prefs.chatId, body)) return;
          }
          await client.query('UPDATE notification_prefs SET digest_last_sent_at=$3 WHERE account_id=$1 AND user_id=$2',
            [candidate.accountId, candidate.userId, dueAt]);
        } finally {
          if (locked) await client.query('SELECT pg_advisory_unlock(60768,$1::int)', [candidate.userId]);
          client.release();
        }
      }));
    } catch (error) { logger.error({ err: error, userId: candidate.userId }, 'digest delivery failed'); }
  }
}
