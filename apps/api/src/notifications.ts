import type pg from 'pg';
import { t } from '@avateam/shared';
import { pool, type Db } from './db.js';
import { accountId } from './metamodel.js';
import { projectRecordScopeSql, readScopeOf, type ReadScope } from './dev/project-access.js';
import { digestDaysSchema, digestTimeSchema, notificationChannelsSchema, type NotificationChannels } from './notification-policy.js';
import { runWithActorPermissions } from './permission-context.js';
import { recordReadScopeSql, type Viewer } from './records.js';
import { actingRole } from './auth/acting-role.js';
import { notificationEmailStatus } from './notification-email.js';

// Текст уведомления тоже содержит названия и комментарии к записи.
function visibleNotificationSql(viewer: Viewer, params: unknown[], readScope: ReadScope, browser = false): string {
  const scope = recordReadScopeSql(viewer, params, readScope);
  return `${browser ? 'n.browser' : 'n.in_app'} AND (n.record_id IS NULL OR (r.id IS NOT NULL AND r.deleted_at IS NULL ${scope}))`;
}

async function withNotificationViewer<T>(userId: number, read: (viewer: Viewer) => Promise<T>): Promise<T> {
  return runWithActorPermissions(userId, async () => {
    const user = (await pool.query<Pick<Viewer, 'role' | 'isStaff'>>(
      'SELECT role,is_staff AS "isStaff" FROM users WHERE account_id=$1 AND id=$2 AND status=\'active\'', [await accountId(), userId],
    )).rows[0];
    if (!user) throw Object.assign(new Error(t('Пользователь недоступен')), { status: 403 });
    return read({ userId, role: actingRole(userId, user.role), isStaff: user.isStaff });
  });
}

/**
 * Внутренние уведомления пользователей.
 *
 * Записи создаются доменным слоем (records.ts) при назначении исполнителя,
 * новом комментарии и смене статуса. Чтение/пометка прочитанным — только свои
 * (по user_id), вызывается из защищённой зоны API.
 *
 * BIGINT парсится в JS number (см. db.ts), поэтому id/recordId — числа.
 */

export interface NotificationItem {
  id: number;
  type: string;
  text: string;
  recordId: number | null;
  recordTitle: string | null;
  read: boolean;
  createdAt: string;
}

export interface NotificationList {
  items: NotificationItem[];
  browserItems?: NotificationItem[];
  unread: number;
}

/**
 * Вставляет одну нотификацию. Может работать в переданной транзакции (client),
 * чтобы создание уведомления было атомарно с породившей его мутацией.
 */
/** Из списка получателей убрать тех, кто замьютил данный тип уведомления. */
async function dropMuted(db: Db, accountId: number, userIds: number[], type: string): Promise<number[]> {
  if (!userIds.length) return userIds;
  const muted = (await db.query(
    `SELECT user_id AS "userId" FROM notification_prefs
      WHERE account_id=$1 AND user_id = ANY($2::bigint[]) AND $3 = ANY(muted_types)`,
    [accountId, userIds, type]
  )).rows as { userId: number }[];
  if (!muted.length) return userIds;
  const mutedSet = new Set(muted.map((m) => m.userId));
  return userIds.filter((u) => !mutedSet.has(u));
}

/**
 * telegram_sent_at при вставке: NULL — адресат привязал Telegram (chat_id есть),
 * доставку подхватит воркер (worker.ts:telegramNotifyTick); now() — привязки нет,
 * рассылать нечего, и строка сразу считается «закрытой» (не копится в очереди
 * ожидания навсегда — см. 0108_telegram_notifications.sql).
 */
const TELEGRAM_SENT_AT_EXPR = `(SELECT CASE WHEN u.telegram_chat_id IS NULL
    OR COALESCE((p.channels->$3->>'telegram')::boolean, true)=false THEN now() END
    FROM users u LEFT JOIN notification_prefs p ON p.user_id=u.id AND p.account_id=$1 WHERE u.id = uid)`;
const IN_APP_EXPR = `COALESCE((SELECT (p.channels->$3->>'inApp')::boolean FROM notification_prefs p
    WHERE p.user_id=uid AND p.account_id=$1), true)`;

/**
 * Получатель обязан существовать в этом аккаунте и быть активным.
 *
 * Было (GitLab #302): список получателей собирали раньше, чем вставляли, а
 * вставляли как есть. Сотрудника удалили между выборкой и вставкой —
 * notifications_user_id_fkey ронял весь INSERT, а с ним и транзакцию
 * вызывающего: эскалация SLA откатывалась целиком, и из-за одного исчезнувшего
 * адресата уведомления не получал никто. Стало: исчезнувший или отключённый
 * адресат молча пропускается, остальные получают своё.
 *
 * Одной проверки «существует» мало: удаление, начатое до вставки и ещё не
 * зафиксированное, она не видит, а внешний ключ — видит. Поэтому строки
 * получателей берутся под FOR KEY SHARE: вставка дожидается исхода удаления и
 * пропускает исчезнувшего. Ту же блокировку берёт сам внешний ключ, так что
 * обычным правкам сотрудника она не мешает; порядок по id — против взаимных.
 */
export const RECIPIENTS_SQL = `SELECT u.id AS uid FROM users u
      WHERE u.id = ANY($2::bigint[]) AND u.account_id = $1 AND u.status = 'active'
      ORDER BY u.id FOR KEY SHARE`;

// До матрицы системные уведомления показывались только для четырёх событий
// открытого приложения. Для остальных типов и почты требуется явное включение.
const BROWSER_EXPR = `COALESCE((SELECT (p.channels->$3->>'browser')::boolean FROM notification_prefs p
    WHERE p.user_id=uid AND p.account_id=$1), $3 IN ('assigned','comment','mention','status','task_returned','blocker_resolved','decision_needed','pipeline_failed','release_at_risk') AND ${IN_APP_EXPR})`;
const EMAIL_EXPR = `EXISTS (SELECT 1 FROM notification_prefs p JOIN users u ON u.id=p.user_id AND u.account_id=p.account_id
    WHERE p.user_id=uid AND p.account_id=$1 AND u.is_staff AND p.email_verified_address=u.email
      AND p.email_verified_at IS NOT NULL AND p.channels->$3->>'email'='true')`;

// Собирается при вызове, а не при загрузке модуля: project-access и records
// импортируют друг друга по кругу с этим файлом.
function insertSql(): string {
  return `WITH recipients AS MATERIALIZED (${RECIPIENTS_SQL})
     INSERT INTO notifications (account_id, user_id, type, text, record_id, telegram_sent_at, in_app, browser, email_pending)
     SELECT $1, uid, $3, $4, $5, ${TELEGRAM_SENT_AT_EXPR}, ${IN_APP_EXPR}, ${BROWSER_EXPR}, ${EMAIL_EXPR} FROM recipients
      WHERE ($5::bigint IS NULL OR EXISTS (SELECT 1 FROM records r
          WHERE r.id=$5 AND r.account_id=$1 AND ${projectRecordScopeSql('uid')}))`;
}

export async function notify(
  accountId: number,
  userId: number,
  type: string,
  text: string,
  recordId?: number | null,
  client?: pg.PoolClient
): Promise<void> {
  const db: Db = client ?? pool;
  if (!(await dropMuted(db, accountId, [userId], type)).length) return; // тип замьючен
  await db.query(
    insertSql(),
    [accountId, [userId], type, text, recordId ?? null]
  );
}

/**
 * Вставляет нотификации пачкой для нескольких пользователей (дедуп userIds).
 * Пустой список получателей — no-op. Замьютившие данный тип — пропускаются.
 */
export async function notifyMany(
  accountId: number,
  userIds: number[],
  type: string,
  text: string,
  recordId?: number | null,
  client?: pg.PoolClient
): Promise<void> {
  const db: Db = client ?? pool;
  const unique = await dropMuted(db, accountId, [...new Set(userIds)], type);
  if (!unique.length) return;
  // Один INSERT с unnest по массиву получателей — параметризовано.
  await db.query(
    insertSql(),
    [accountId, unique, type, text, recordId ?? null]
  );
}

/**
 * Список последних уведомлений пользователя + счётчик непрочитанных.
 * recordTitle подтягивается LEFT JOIN'ом по records (может быть null).
 */
export async function listNotifications(userId: number, limit = 30, browser = false): Promise<NotificationList> {
  return withNotificationViewer(userId, viewer => listNotificationsForViewer(viewer, limit, browser));
}

async function listNotificationsForViewer(viewer: Viewer, limit: number, browser: boolean): Promise<NotificationList> {
  const userId = viewer.userId;
  const readScope = await readScopeOf(viewer);
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit) || 30));
  const itemParams: unknown[] = [userId, safeLimit];
  const itemScope = visibleNotificationSql(viewer, itemParams, readScope);
  const items = (await pool.query(
    `SELECT n.id, n.type, n.text,
            n.record_id AS "recordId", r.title AS "recordTitle",
            (n.read_at IS NOT NULL) AS read,
            n.created_at AS "createdAt"
       FROM notifications n
       LEFT JOIN records r ON r.id = n.record_id
      WHERE n.user_id = $1 AND ${itemScope}
      ORDER BY n.id DESC
      LIMIT $2`,
    itemParams
  )).rows as NotificationItem[];

  const countParams: unknown[] = [userId];
  const countScope = visibleNotificationSql(viewer, countParams, readScope);
  const unread = Number(
    (await pool.query(
      `SELECT COUNT(*)::int AS c FROM notifications n
        LEFT JOIN records r ON r.id=n.record_id
        WHERE n.user_id=$1 AND n.read_at IS NULL AND ${countScope}`,
      countParams
    )).rows[0]?.c ?? 0
  );

  if (!browser) return { items, unread };

  // Независимая выборка для разрешившего показ устройства. Не влияет на счётчик
  // и лимит колокольчика. Учитываем права и отключение канала после создания события.
  const browserParams: unknown[] = [userId, safeLimit];
  const browserScope = visibleNotificationSql(viewer, browserParams, readScope, true);
  const browserItems = (await pool.query<NotificationItem>(
    `SELECT n.id,n.type,n.text,n.record_id AS "recordId",r.title AS "recordTitle",
            false AS read,n.created_at AS "createdAt"
       FROM notifications n LEFT JOIN records r ON r.id=n.record_id
       LEFT JOIN notification_prefs p ON p.user_id=n.user_id AND p.account_id=n.account_id
      WHERE n.user_id=$1 AND n.read_at IS NULL AND ${browserScope}
        AND NOT COALESCE(n.type=ANY(p.muted_types), false)
        AND COALESCE((p.channels->n.type->>'browser')::boolean,
          n.type IN ('assigned','comment','mention','status','task_returned','blocker_resolved','decision_needed','pipeline_failed','release_at_risk') AND n.in_app)
      ORDER BY n.id DESC LIMIT $2`, browserParams,
  )).rows;
  return { items, unread, browserItems };
}

/**
 * «Прочитать все» действует в пределах текущей видимости колокольчика.
 * Клик по системному окну передаёт конкретный id даже без канала «В приложении».
 */
export async function markRead(userId: number, ids?: number[]): Promise<void> {
  if (ids && ids.length) {
    await pool.query(
      'UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL AND id = ANY($2::bigint[])',
      [userId, ids]
    );
    return;
  }
  await withNotificationViewer(userId, async viewer => {
    const params: unknown[] = [userId];
    const scope = visibleNotificationSql(viewer, params, await readScopeOf(viewer));
    await pool.query(
      `UPDATE notifications SET read_at=now()
        WHERE user_id=$1 AND read_at IS NULL AND id IN (
          SELECT n.id FROM notifications n LEFT JOIN records r ON r.id=n.record_id
           WHERE n.user_id=$1 AND n.read_at IS NULL AND ${scope}
        )`, params,
    );
  });
}

// ─── Настройки уведомлений + дайджест ────────────────────────────────────────

export interface NotificationPrefs {
  mutedTypes: string[];
  digestEnabled: boolean;
  channels: NotificationChannels;
  digestTime: string;
  digestDays: number[];
}
export interface NotificationDigest {
  groups: { type: string; count: number; lastAt: string }[];
  total: number;
}

/** Настройки уведомлений пользователя (дефолт — ничего не замьючено, дайджест выкл). */
export async function getPrefs(userId: number): Promise<NotificationPrefs> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT muted_types AS "mutedTypes", digest_enabled AS "digestEnabled", channels,
            digest_time AS "digestTime", digest_days AS "digestDays"
       FROM notification_prefs WHERE account_id=$1 AND user_id=$2`,
    [acc, userId]
  )).rows[0] as NotificationPrefs | undefined;
  return row ?? { mutedTypes: [], digestEnabled: false, channels: {}, digestTime: '09:00', digestDays: [1, 2, 3, 4, 5] };
}

/** Сохранить настройки (upsert). mutedTypes нормализуем до строк. */
export async function setPrefs(
  userId: number, patch: { mutedTypes?: unknown; digestEnabled?: unknown; channels?: unknown; digestTime?: unknown; digestDays?: unknown }
): Promise<NotificationPrefs> {
  const acc = await accountId();
  const current = await getPrefs(userId);
  /*
   * Неверный тип значения — отказ, а не «оставим как было».
   *
   * `{"mutedTypes":"x"}` принимался с ответом 200: клиент считал, что настройка
   * сохранена, а сервер её выбрасывал.
   */
  if (patch.mutedTypes !== undefined && !Array.isArray(patch.mutedTypes)) {
    throw Object.assign(new Error(t('mutedTypes должен быть массивом строк')), { status: 400 });
  }
  if (patch.digestEnabled !== undefined && typeof patch.digestEnabled !== 'boolean') {
    throw Object.assign(new Error(t('digestEnabled должен быть true или false')), { status: 400 });
  }
  const mutedTypes = Array.isArray(patch.mutedTypes)
    ? [...new Set(patch.mutedTypes.filter((item): item is string => typeof item === 'string' && item.length > 0 && item.length <= 64))]
    : current.mutedTypes;
  const digestEnabled = patch.digestEnabled === undefined ? current.digestEnabled : !!patch.digestEnabled;
  const channels = patch.channels === undefined ? current.channels : notificationChannelsSchema.parse(patch.channels);
  if (Object.entries(channels).some(([type, value]) => value.email && !current.channels[type]?.email)
      && await notificationEmailStatus(userId) !== 'verified') {
    throw Object.assign(new Error(t('Для почтовых уведомлений подтвердите адрес и проверьте доступность почты')), { status: 400 });
  }
  const digestTime = patch.digestTime === undefined ? current.digestTime : digestTimeSchema.parse(patch.digestTime);
  const digestDays = patch.digestDays === undefined ? current.digestDays : digestDaysSchema.parse(patch.digestDays);
  await pool.query(
    `INSERT INTO notification_prefs (account_id, user_id, muted_types, digest_enabled, channels, digest_time, digest_days)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (account_id, user_id)
     DO UPDATE SET muted_types=EXCLUDED.muted_types, digest_enabled=EXCLUDED.digest_enabled,
       channels=EXCLUDED.channels, digest_time=EXCLUDED.digest_time, digest_days=EXCLUDED.digest_days, updated_at=now()`,
    [acc, userId, mutedTypes, digestEnabled, JSON.stringify(channels), digestTime, digestDays]
  );
  return { mutedTypes, digestEnabled, channels, digestTime, digestDays };
}

/** Дайджест непрочитанного: группировка по типу с количеством и временем последнего. */
export async function notificationDigest(userId: number): Promise<NotificationDigest> {
  return withNotificationViewer(userId, viewer => notificationDigestForViewer(viewer));
}

async function notificationDigestForViewer(viewer: Viewer): Promise<NotificationDigest> {
  const userId = viewer.userId;
  const params: unknown[] = [userId];
  const scope = visibleNotificationSql(viewer, params, await readScopeOf(viewer));
  const groups = (await pool.query(
    `SELECT n.type, count(*)::int AS count, max(n.created_at) AS "lastAt"
       FROM notifications n LEFT JOIN records r ON r.id=n.record_id
      WHERE n.user_id=$1 AND n.read_at IS NULL AND ${scope}
      GROUP BY n.type ORDER BY count DESC`,
    params
  )).rows as { type: string; count: number; lastAt: string }[];
  const total = groups.reduce((s, g) => s + g.count, 0);
  return { groups, total };
}
