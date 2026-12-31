import { z } from 'zod';
import { bypassQuery, pool, tx, type Db } from './db.js';
import { avatarColumnsSql } from './user-avatar-meta.js';
import { personDisplayName } from './user-name.js';
import { verifyPassword } from './auth/password.js';
import type { RequestMeta } from './auth/session-admin.js';
import type { SessionUser } from './auth/sessions.js';
import { recordAuthEvent } from './security/login-guard.js';
import { log } from './logger.js';
import {
  AVATAR_DISPLAY_SIZES,
  SUPPORTED_LOCALES,
  normalizeLocale,
  t,
  type AvatarDisplaySize,
  type Locale,
} from '@avateam/shared';

const lg = log('auth');

type ProfileOwner = Pick<SessionUser, 'accountId' | 'userId'> & Partial<Pick<SessionUser, 'sessionId' | 'login'>>;
export interface OwnProfile {
  id: number;
  login: string;
  name: string;
  surname: string;
  email: string | null;
  description: string;
  phone: string;
  jobTitle: string;
  department: string;
  avatarDisplaySize: AvatarDisplaySize;
  avatarUrl: string | null;
  avatarVersion: number;
  locale: Locale | null;
}

const emailSchema = z.preprocess(value => typeof value === 'string'
  ? value.trim().toLowerCase() || null : value,
z.string().max(254, 'E-mail должен быть не длиннее 254 символов').email('Укажите действительный e-mail').nullable());

export const ownProfilePatchSchema = z.strictObject({
  name: z.string().trim().min(1, 'Укажите имя').max(100, 'Имя должно быть не длиннее 100 символов').optional(),
  surname: z.string().trim().max(100, 'Фамилия должна быть не длиннее 100 символов').optional(),
  email: emailSchema.optional(),
  description: z.string().trim().max(2000, 'Описание должно быть не длиннее 2000 символов').optional(),
  phone: z.string().trim().max(50, 'Телефон должен быть не длиннее 50 символов').optional(),
  jobTitle: z.string().trim().max(200, 'Должность должна быть не длиннее 200 символов').optional(),
  department: z.string().trim().max(200, 'Подразделение должно быть не длиннее 200 символов').optional(),
  avatarDisplaySize: z.enum(AVATAR_DISPLAY_SIZES).optional(),
  locale: z.enum(SUPPORTED_LOCALES).nullable().optional(),
  currentPassword: z.string().min(1).max(256).optional(),
}, 'Профиль принимает только личные данные и размер аватаров')
  .refine(
    ({ currentPassword: _pw, ...fields }) => Object.values(fields).some(value => value !== undefined),
    'Укажите данные, которые нужно изменить',
  );
export type OwnProfilePatch = z.input<typeof ownProfilePatchSchema>;

const profileColumns = `u.id,u.login,u.name,u.surname,u.email,coalesce(u.description,'') AS description,
  u.phone,u.job_title AS "jobTitle",u.department,u.avatar_display_size AS "avatarDisplaySize",u.locale,${avatarColumnsSql('u')}`;
const notFound = () => Object.assign(new Error('Профиль не найден'), { status: 404 });

function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export async function getOwnProfile(owner: ProfileOwner, db: Db = pool): Promise<OwnProfile> {
  const row = (await db.query(`SELECT ${profileColumns} FROM users u WHERE u.account_id=$1 AND u.id=$2`,
    [owner.accountId, owner.userId])).rows[0];
  if (!row) throw notFound();
  return { id: Number(row.id), login: row.login, name: row.name, surname: row.surname,
    email: row.email, description: row.description, phone: row.phone ?? '', jobTitle: row.jobTitle ?? '', department: row.department ?? '',
    avatarDisplaySize: row.avatarDisplaySize === 'small' || row.avatarDisplaySize === 'large' ? row.avatarDisplaySize : 'normal',
    avatarUrl: row.avatarUrl ?? null, avatarVersion: Number(row.avatarVersion ?? 0),
    locale: normalizeLocale(row.locale) };
}

/** Только владелец сессии: привилегированные поля даже не входят в допустимый патч. */
export async function patchOwnProfile(owner: ProfileOwner, input: unknown, db?: Db,
  identityDb: Db = { query: bypassQuery }, meta?: RequestMeta): Promise<OwnProfile> {
  const patch = ownProfilePatchSchema.parse(input);
  const work = async (connection: Db) => {
    const before = (await connection.query(
      'SELECT name,surname,email,login,password_hash FROM users WHERE account_id=$1 AND id=$2 FOR UPDATE',
      [owner.accountId, owner.userId],
    )).rows[0];
    if (!before) throw notFound();
    const previousEmail = typeof before.email === 'string' ? before.email.trim().toLowerCase() || null : null;
    const emailChanged = patch.email !== undefined && patch.email !== previousEmail;
    const login = owner.login ?? (typeof before.login === 'string' ? before.login : '');
    if (emailChanged) {
      // Смена адреса для входа защищена текущим паролем (GitLab #287),
      // иначе оставленная без присмотра сессия позволила бы угнать учётку.
      if (!patch.currentPassword) {
        throw Object.assign(new Error('Для смены e-mail введите текущий пароль'), { status: 403 });
      }
      if (!(await verifyPassword(patch.currentPassword, before.password_hash))) {
        await recordAuthEvent('email_change_failed', {
          login,
          ip: meta?.ip ?? '',
          accountId: owner.accountId,
          userAgent: meta?.userAgent ?? null,
          details: { userId: owner.userId },
        }, identityDb);
        throw Object.assign(new Error('Неверный текущий пароль'), { status: 403 });
      }
      if (patch.email != null) {
        // Вход ищет login/email глобально, ещё до выбора аккаунта. Здесь нужен тот
        // же охват, но наружу выходит только boolean, без чужих учёток и данных.
        // Общий ключ сериализует смену одного адреса через этот self-service путь.
        await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`user-profile-email:${patch.email}`]);
        const identity = (await identityDb.query(`SELECT EXISTS(SELECT 1 FROM users WHERE type='user'
          AND (lower(email)=$1 OR lower(login)=$1) AND NOT (account_id=$2 AND id=$3)) AS taken`,
        [patch.email, owner.accountId, owner.userId])).rows[0];
        if (typeof identity?.taken !== 'boolean') throw new Error('Не удалось проверить доступность адреса входа');
        if (identity.taken) throw Object.assign(new Error('Этот e-mail уже используется для входа. Укажите другой адрес'), { status: 409 });
      }
    }
    const columns = {
      name: 'name',
      surname: 'surname',
      email: 'email',
      description: 'description',
      phone: 'phone',
      jobTitle: 'job_title',
      department: 'department',
      avatarDisplaySize: 'avatar_display_size',
      locale: 'locale',
    } as const;
    const keysToUpdate = (Object.keys(columns) as Array<keyof typeof columns>)
      .filter((key) => patch[key] !== undefined);
    const assignments = keysToUpdate.map((key, index) => `${columns[key]}=$${index + 1}`);
    const values: unknown[] = [
      ...keysToUpdate.map((key) => patch[key]),
      owner.accountId,
      owner.userId,
    ];
    let updated;
    try {
      updated = await connection.query(`UPDATE users SET ${assignments.join(',')}
        WHERE account_id=$${values.length - 1} AND id=$${values.length} RETURNING id`, values);
    } catch (err) {
      if (err && typeof err === 'object' && (err as { code?: unknown }).code === '23505') {
        throw Object.assign(new Error(t('Этот e-mail уже используется для входа. Укажите другой адрес')), { status: 409 });
      }
      throw err;
    }
    if (!updated.rows.length) throw notFound();
    if (patch.name !== undefined || patch.surname !== undefined) {
      // Как в административной карточке: получатели писем видят актуальное имя.
      await connection.query('UPDATE email_mailboxes SET display_name=$3 WHERE account_id=$1 AND user_id=$2',
        [owner.accountId, owner.userId, personDisplayName(patch.name ?? before.name, patch.surname ?? before.surname)]);
    }
    return {
      profile: await getOwnProfile(owner, connection),
      emailChanged,
      previousEmail,
      nextEmail: patch.email ?? null,
      login,
    };
  };
  const result = await (db ? work(db) : tx(work));
  if (result.emailChanged) {
    const revoked = owner.sessionId != null
      ? ((await identityDb.query(
        'DELETE FROM sessions WHERE account_id=$1 AND user_id=$2 AND id<>$3',
        [owner.accountId, owner.userId, owner.sessionId],
      )).rowCount ?? 0)
      : ((await identityDb.query(
        'DELETE FROM sessions WHERE account_id=$1 AND user_id=$2',
        [owner.accountId, owner.userId],
      )).rowCount ?? 0);
    await recordAuthEvent('email_changed', {
      login: result.login,
      ip: meta?.ip ?? '',
      accountId: owner.accountId,
      userAgent: meta?.userAgent ?? null,
      details: {
        userId: owner.userId,
        from: maskEmail(result.previousEmail),
        to: maskEmail(result.nextEmail),
        revokedSessions: revoked,
      },
    }, identityDb);
    lg.info({ userId: owner.userId, accountId: owner.accountId, revokedSessions: revoked }, 'e-mail изменён владельцем учётной записи');
  }
  return result.profile;
}

/**
 * Проверить уникальность e-mail/логина глобально по всем type='user' (вход в
 * auth/routes.ts ищет по обоим полям без учёта регистра до выбора аккаунта, #650).
 * Использует тот же advisory lock, что и patchOwnProfile, с сортировкой ключей
 * для защиты от взаимных блокировок.
 */
export async function assertLoginIdentitiesFree(
  c: Db,
  checks: readonly { value: string; message: string }[],
  exclude: { accountId: number; userId: number } | null,
  identityDb: Db = { query: bypassQuery },
): Promise<void> {
  const byKey = new Map<string, string>();
  for (const item of checks) {
    const normalized = item.value.trim().toLowerCase();
    if (normalized && !byKey.has(normalized)) byKey.set(normalized, item.message);
  }
  const sortedKeys = [...byKey.keys()].sort();
  for (const key of sortedKeys) {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`user-profile-email:${key}`]);
  }
  for (const key of sortedKeys) {
    const sql = exclude
      ? `SELECT EXISTS(SELECT 1 FROM users WHERE type='user'
           AND (lower(email)=$1 OR lower(login)=$1)
           AND NOT (account_id=$2 AND id=$3)) AS taken`
      : `SELECT EXISTS(SELECT 1 FROM users WHERE type='user'
           AND (lower(email)=$1 OR lower(login)=$1)) AS taken`;
    const params = exclude ? [key, exclude.accountId, exclude.userId] : [key];
    const identity = (await identityDb.query(sql, params)).rows[0] as { taken?: unknown } | undefined;
    if (typeof identity?.taken !== 'boolean') {
      throw new Error(t('Не удалось проверить доступность адреса входа'));
    }
    if (identity.taken) {
      throw Object.assign(new Error(byKey.get(key)!), { status: 409 });
    }
  }
}
