import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { DEV_NOTIFICATION_TYPES, i18n, t } from '@avateam/shared';
import { pool, runWithAccount } from './db.js';
import { getMailProvider } from './email/provider.js';
import { log } from './logger.js';
import { accountId } from './metamodel.js';
import { runWithPermissionRole } from './permission-context.js';
import { recordReadScopeSql, type Viewer } from './records.js';

const logger = log('notification-email');
const address = z.string().email().max(254);
type EmailStatus = 'unavailable' | 'missing' | 'unverified' | 'pending' | 'verified';

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

// Сервисная отправка через системный SMTP. Личные ящики и тестовый провайдер
// без явно настроенного транспорта для этого канала не подходят.
function sender() {
  const from = (process.env.SMTP_FROM || process.env.SMTP_USER || '').trim();
  if (!process.env.SMTP_HOST?.trim() || !address.safeParse(from).success) return null;
  const provider = getMailProvider();
  return provider && { from, provider };
}

export async function notificationEmailStatus(userId: number): Promise<EmailStatus> {
  if (!sender()) return 'unavailable';
  const user = (await pool.query<{ email: string | null; verified: boolean; pending: boolean }>(
    `SELECT u.email, p.email_verified_address = u.email AS verified,
            p.email_code_address = u.email AND p.email_code_hash IS NOT NULL
              AND p.email_code_sent_at > now() - interval '15 minutes' AND p.email_code_attempts < 5 AS pending
       FROM users u LEFT JOIN notification_prefs p ON p.account_id=u.account_id AND p.user_id=u.id
      WHERE u.account_id=$1 AND u.id=$2 AND u.status='active' AND u.is_staff`,
    [await accountId(), userId],
  )).rows[0];
  if (!user || !address.safeParse(user.email).success) return 'missing';
  return user.verified ? 'verified' : user.pending ? 'pending' : 'unverified';
}

function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

export async function requestNotificationEmailCode(userId: number): Promise<void> {
  const smtp = sender();
  if (!smtp) fail(503, t('Системная отправка почты не настроена'));
  const account = await accountId();
  // Адрес берём только из своей активной учётной записи. Атомарный лимит действует
  // на пользователя даже при смене IP и параллельных запросах на разные узлы.
  const code = randomBytes(12).toString('hex');
  const target = (await pool.query<{ email: string }>(
    `INSERT INTO notification_prefs AS p
       (account_id, user_id, email_code_address, email_code_hash, email_code_sent_at)
     SELECT u.account_id,u.id,u.email,$3,now() FROM users u
      WHERE u.account_id=$1 AND u.id=$2 AND u.status='active' AND u.is_staff AND u.email IS NOT NULL
     ON CONFLICT (account_id,user_id) DO UPDATE SET
       email_code_address=EXCLUDED.email_code_address,email_code_hash=EXCLUDED.email_code_hash,
       email_code_sent_at=now(),email_code_attempts=0
     WHERE (p.email_code_sent_at IS NULL OR p.email_code_sent_at <= now() - interval '15 minutes')
       AND p.email_verified_address IS DISTINCT FROM EXCLUDED.email_code_address
     RETURNING email_code_address AS email`, [account, userId, hashCode(code)],
  )).rows[0];
  if (!target) fail(429, t('Проверьте адрес в профиле. Новый код можно запросить раз в 15 минут'));
  if (!address.safeParse(target.email).success) fail(400, t('Укажите один корректный адрес в профиле'));
  try {
    await smtp.provider.send({
      from: smtp.from, to: [target.email], autoSubmitted: true, subject: t('Подтверждение почты для уведомлений Team ERP'),
      text: t('Код подтверждения почты в Team ERP действует 15 минут.\n\n{code}\n\nЕсли вы не запрашивали код, проигнорируйте письмо.', { code }),
    });
  } catch {
    fail(502, t('Не удалось отправить код. Проверьте адрес и повторите через 15 минут'));
  }
}

export async function verifyNotificationEmail(userId: number, input: unknown): Promise<void> {
  if (!sender()) fail(503, t('Системная отправка почты не настроена'));
  if (typeof input !== 'string' || !/^[0-9a-f]{24}$/i.test(input.trim())) fail(400, t('Введите код из письма'));
  const params = [await accountId(), userId, hashCode(input.trim().toLowerCase())];
  const condition = `p.account_id=$1 AND p.user_id=$2 AND u.account_id=p.account_id AND u.id=p.user_id
      AND u.status='active' AND u.is_staff AND p.email_code_address=u.email
      AND p.email_code_hash IS NOT NULL AND p.email_code_sent_at > now() - interval '15 minutes'`;
  const attempt = (await pool.query<{ matched: boolean }>(
    `UPDATE notification_prefs p SET email_code_attempts=email_code_attempts+1 FROM users u
      WHERE ${condition} AND p.email_code_attempts<5 RETURNING p.email_code_hash=$3 AS matched`, params,
  )).rows[0];
  if (!attempt?.matched) fail(400, t('Код неверный или устарел'));
  // Подтверждение нового адреса само по себе не включает ни одного события.
  const confirmed = await pool.query(
    `UPDATE notification_prefs p SET email_verified_address=u.email,email_verified_at=now(),
       email_code_hash=NULL,email_code_address=NULL,
       channels=COALESCE((SELECT jsonb_object_agg(key,value-'email') FROM jsonb_each(p.channels)), '{}'::jsonb)
       FROM users u WHERE ${condition} AND p.email_code_hash=$3`, params,
  );
  if (!confirmed.rowCount) fail(400, t('Код неверный или устарел'));
}

interface Recipient { accountId: number; userId: number }

// Системный воркер выбирает лишь номера получателей с ожидающими событиями.
// Адрес и доступ к записям проверяются уже в контексте получателя.
export const EMAIL_RECIPIENTS_SQL = `SELECT n.account_id AS "accountId",n.user_id AS "userId" FROM notifications n
       JOIN notification_prefs p ON p.user_id=n.user_id AND p.account_id=n.account_id
       JOIN users u ON u.id=n.user_id AND u.account_id=n.account_id
      WHERE n.email_pending AND (p.email_retry_at IS NULL OR p.email_retry_at<=now())
        AND u.status='active' AND u.is_staff
      GROUP BY n.account_id,n.user_id ORDER BY min(n.id) LIMIT 30`;

// В письмо попадают только подписи из списка. Сырой тип может содержать
// пользовательский текст, поэтому неизвестные события суммируем без названий.
const emailLabels = new Map<string, string>([
  ['comment', i18n('Комментарии')], ['status', i18n('Смена статуса')], ['assigned', i18n('Назначения')],
  ['mention', i18n('Упоминания')], ['sla', i18n('Просрочки SLA')], ['reminder', i18n('Напоминания')],
  ['email', i18n('Письма')], ['ticket_new', i18n('Новые обращения')], ['client_message', i18n('Сообщения клиентов')],
  ['bug_report', i18n('Новые сообщения об ошибках')], ['bug_fixed', i18n('Исправленные ошибки')],
  ['bug_comment', i18n('Комментарии к сообщениям об ошибках')], ['mail_sync_failed', i18n('Ошибки синхронизации почты')],
  ['signup_request', i18n('Заявки на регистрацию')], ['api_key', i18n('Истекающие ключи MCP')],
  ['contract_renewal', i18n('Продление договоров')], ['deal_stagnation', i18n('Сделки без движения')],
  ['kb_ack_requested', i18n('Ознакомление со статьёй БЗ')],
  ['kb_review_due', i18n('Проверка статьи БЗ')],
  ['kb_article_requested', i18n('Запрос статьи в БЗ')],
  ['kb_article_outdated', i18n('Статья БЗ устарела')],
  ...DEV_NOTIFICATION_TYPES.map((item): [string, string] => [item.type, item.label]),
]);

async function deliver(recipient: Recipient, smtp: NonNullable<ReturnType<typeof sender>>): Promise<void> {
  const { accountId: account, userId } = recipient;
  // Не чаще одного общего письма в 15 минут. Резервируем получателя до внешнего
  // вызова без открытой транзакции. При сбое события остаются на повтор.
  const user = (await pool.query<Pick<Viewer, 'role' | 'isStaff'>>(
    `UPDATE notification_prefs p SET email_retry_at=now()+interval '15 minutes' FROM users u
      WHERE p.account_id=$1 AND p.user_id=$2 AND (p.email_retry_at IS NULL OR p.email_retry_at<=now())
        AND u.account_id=p.account_id AND u.id=p.user_id AND u.status='active' AND u.is_staff
      RETURNING u.role,u.is_staff AS "isStaff"`, [account, userId],
  )).rows[0];
  if (!user) return;
  const params: unknown[] = [account, userId];
  const scope = recordReadScopeSql({ ...user, userId }, params);
  const items = (await pool.query<{ id: number; type: string; email: string | null }>(
    `SELECT n.id, n.type, CASE WHEN n.read_at IS NULL AND n.created_at >= p.email_verified_at
        AND n.created_at > now()-interval '1 day' AND p.email_verified_address=u.email
        AND u.status='active' AND u.is_staff AND NOT n.type=ANY(p.muted_types)
        AND p.channels->n.type->>'email'='true'
        AND (n.record_id IS NULL OR (r.id IS NOT NULL AND r.deleted_at IS NULL ${scope}))
        THEN u.email END AS email
       FROM notifications n JOIN users u ON u.id=n.user_id AND u.account_id=n.account_id
       JOIN notification_prefs p ON p.account_id=n.account_id AND p.user_id=n.user_id
       LEFT JOIN records r ON r.id=n.record_id
      WHERE n.account_id=$1 AND n.user_id=$2 AND n.email_pending ORDER BY n.id DESC LIMIT 500`, params,
  )).rows;
  const email = items.find(row => row.email)?.email;
  if (email && address.safeParse(email).success) {
    const counts = new Map<string, number>();
    for (const item of items) {
      // У скрытых, прочитанных или отключённых событий запрос обнуляет email.
      if (item.email !== email) continue;
      const label = t(emailLabels.get(item.type) ?? 'Другие уведомления');
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const digestTitle = t('Новые уведомления Team ERP');
    await smtp.provider.send({
      from: smtp.from, to: [email], subject: digestTitle, autoSubmitted: true,
      text: [digestTitle, ...Array.from(counts, ([label, count]) => `${label}: ${count}`)].join('\n'),
    });
  }
  if (items.length) await pool.query(
    'UPDATE notifications SET email_pending=false WHERE account_id=$1 AND user_id=$2 AND id=ANY($3::bigint[])',
    [account, userId, items.map(item => item.id)],
  );
}

export async function notificationEmailTick(nextRecipients: () => Promise<Recipient[]>): Promise<void> {
  const smtp = sender();
  if (!smtp) return;
  const recipients = await nextRecipients();
  for (const recipient of recipients) {
    try {
      await runWithAccount(recipient.accountId, () =>
        runWithPermissionRole(recipient.userId, () => deliver(recipient, smtp)));
    } catch {
      // Ошибки SMTP могут содержать адреса, заголовки и параметры соединения.
      logger.error({ userId: recipient.userId }, 'Не удалось доставить почтовое уведомление');
    }
  }
}
