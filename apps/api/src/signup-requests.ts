// Заявки на регистрацию. Открытая регистрация закрыта: гость оставляет заявку,
// администратор одобряет её (создавая пользователя с назначенной ролью) или
// отклоняет. Публичная часть работает БЕЗ аккаунт-контекста (bypass — заявка
// подаётся до входа), админская — в контексте аккаунта администратора (pool).

import { pool, tx, bypassQuery, bypassConnect, type Db } from './db.js';
import { accountId } from './metamodel.js';
import { hashPassword } from './auth/password.js';
import { notifyMany } from './notifications.js';
import {
  assertMayCreateWithRole,
  createUserWithHash,
  type AdminUser,
  type UserKind,
  type UserRole,
} from './users.js';
import { t } from '@avateam/shared';

const PASSWORD_MIN_LEN = 10;
const PASSWORD_MAX_LEN = 256;
const LOGIN_MAX_LEN = 120;
const NAME_MAX_LEN = 120;
const EMAIL_MAX_LEN = 254;
const COMMENT_MAX_LEN = 1000;
const LIST_LIMIT = 200;

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

// ─── Контракт (camelCase в JSON; совпадает с фронтом) ─────────────────────────

export interface SignupRequestInput {
  login: string;
  password: string;
  name: string;
  surname?: string;
  email?: string;
  comment?: string;
}

export type SignupRequestStatus = 'pending' | 'approved' | 'rejected';

export interface SignupRequest {
  id: number;
  login: string;
  name: string;
  surname: string;
  email: string | null;
  comment: string | null;
  status: SignupRequestStatus;
  rejectReason: string | null;
  createdAt: string;
  decidedAt: string | null;
}

// ─── Публичная подача заявки ──────────────────────────────────────────────────

// До входа пользователь ещё не привязан к организации. Учитываем только
// настройку сервера или единственную организацию, без выбора по данным формы.
async function signupAccountId(): Promise<number> {
  const configured = process.env.SIGNUP_ACCOUNT_ID?.trim();
  const unavailable = () => httpError(503, 'Приём заявок не настроен. Обратитесь к администратору.');
  if (configured && (!/^[1-9]\d*$/.test(configured) || !Number.isSafeInteger(Number(configured)))) {
    throw unavailable();
  }
  const { rows } = configured
    ? await bypassQuery('SELECT id FROM accounts WHERE id=$1', [configured])
    : await bypassQuery('SELECT id FROM accounts ORDER BY id LIMIT 2');
  if (rows.length !== 1) throw unavailable();
  return Number(rows[0].id);
}

/** Принять заявку с формы входа. В базе сохраняется только хеш пароля. */
export async function createSignupRequest(input: SignupRequestInput): Promise<void> {
  const login = input.login.trim();
  const name = input.name.trim();
  const surname = (input.surname ?? '').trim();
  const email = input.email?.trim() || null;
  const comment = input.comment?.trim() || null;
  if (login.length < 2) throw httpError(400, 'Логин слишком короткий');
  if (login.length > LOGIN_MAX_LEN) {
    throw httpError(400, t('{v0}: не длиннее {v1} символов', { v0: 'Логин', v1: LOGIN_MAX_LEN }));
  }
  if (input.password.length < PASSWORD_MIN_LEN) {
    throw httpError(400, t('Пароль должен быть не короче {v0} символов', { v0: PASSWORD_MIN_LEN }));
  }
  if (input.password.length > PASSWORD_MAX_LEN) {
    throw httpError(400, t('{v0}: не длиннее {v1} символов', { v0: 'Пароль', v1: PASSWORD_MAX_LEN }));
  }
  if (name.length === 0) throw httpError(400, 'Не указано имя');
  if (name.length > NAME_MAX_LEN) {
    throw httpError(400, t('{v0}: не длиннее {v1} символов', { v0: 'Имя', v1: NAME_MAX_LEN }));
  }
  if (surname.length > NAME_MAX_LEN) {
    throw httpError(400, t('{v0}: не длиннее {v1} символов', { v0: 'Фамилия', v1: NAME_MAX_LEN }));
  }
  if (email && email.length > EMAIL_MAX_LEN) {
    throw httpError(400, t('{v0}: не длиннее {v1} символов', { v0: 'E-mail', v1: EMAIL_MAX_LEN }));
  }
  if (comment && comment.length > COMMENT_MAX_LEN) {
    throw httpError(400, t('{v0}: не длиннее {v1} символов', { v0: 'Комментарий', v1: COMMENT_MAX_LEN }));
  }

  // Логин глобально уникален без учёта регистра: вход ищет по lower(login).
  if ((await bypassQuery('SELECT 1 FROM users WHERE lower(login) = lower($1) LIMIT 1', [login])).rowCount) {
    throw httpError(409, 'Логин уже занят');
  }

  const acc = await signupAccountId();
  const passwordHash = await hashPassword(input.password);
  try {
    await bypassQuery(
      `INSERT INTO signup_requests (account_id, login, password_hash, name, surname, email, comment)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [acc, login, passwordHash, name, surname, email, comment]
    );
  } catch (e) {
    // 23505 — частичный уникальный индекс pending-заявок по логину.
    if ((e as { code?: string }).code === '23505') {
      throw httpError(409, 'Заявка с этим логином уже на рассмотрении');
    }
    throw e;
  }

  await notifyAdmins(acc, `Новая заявка на регистрацию: ${name} (${login})`);
}

/** Сообщить владельцам/админам аккаунта — незамеченная заявка повиснет навсегда.
 *  Best-effort: сбой уведомления не должен ронять уже принятую заявку. */
async function notifyAdmins(acc: number, text: string): Promise<void> {
  try {
    const admins = (await bypassQuery(
      `SELECT id FROM users
        WHERE account_id = $1 AND type = 'user' AND status = 'active'
          AND role IN ('owner', 'admin')`,
      [acc]
    )).rows as { id: number }[];
    if (!admins.length) return;
    const client = await bypassConnect();
    try {
      await notifyMany(acc, admins.map((a) => Number(a.id)), 'signup_request', text, null, client);
    } finally {
      client.release();
    }
  } catch {
    // Заявка уже в базе — админ увидит её в списке и без колокольчика.
  }
}

// ─── Админская часть (роуты под requireRole('owner','admin')) ─────────────────

const LIST_SELECT = `
  SELECT id, login, name, surname, email, comment, status,
         reject_reason AS "rejectReason",
         created_at AS "createdAt", decided_at AS "decidedAt"
    FROM signup_requests`;

export async function listSignupRequests(status: SignupRequestStatus | 'all'): Promise<SignupRequest[]> {
  const acc = await accountId();
  const byStatus = status === 'all' ? '' : ' AND status = $2';
  const params: unknown[] = status === 'all' ? [acc] : [acc, status];
  const rows = (await pool.query(
    `${LIST_SELECT} WHERE account_id = $1${byStatus} ORDER BY created_at DESC LIMIT ${LIST_LIMIT}`,
    params
  )).rows as (SignupRequest & { createdAt: Date; decidedAt: Date | null })[];
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
  }));
}

interface PendingRow {
  id: number;
  login: string;
  password_hash: string;
  name: string;
  surname: string;
  email: string | null;
  status: SignupRequestStatus;
}

/** Заблокировать pending-заявку в транзакции; не pending → понятная 409 вместо гонки (#651). */
async function lockPendingRequest(c: Db, id: number, acc: number): Promise<PendingRow> {
  const row = (await c.query(
    `SELECT id, login, password_hash, name, surname, email, status
       FROM signup_requests
      WHERE id = $1 AND account_id = $2
        FOR UPDATE`,
    [id, acc]
  )).rows[0] as PendingRow | undefined;
  if (!row) throw httpError(404, t('Заявка не найдена'));
  if (row.status !== 'pending') throw httpError(409, t('Заявка уже рассмотрена'));
  return row;
}

export interface ApproveSignupInput {
  role?: UserRole;
  kind?: UserKind;
}

/**
 * Одобрить заявку атомарно в одной транзакции: блокируем строку FOR UPDATE,
 * создаём пользователя на том же соединении и переводим статус в approved с
 * проверкой `AND status = 'pending'` (#651). При гонке с reject/approve второй
 * запрос получает 409 «Заявка уже рассмотрена», а откат транзакции не оставляет
 * осиротевшего пользователя.
 */
export async function approveSignupRequest(
  id: number,
  input: ApproveSignupInput,
  decidedBy: number,
  actorRole: UserRole
): Promise<AdminUser> {
  assertMayCreateWithRole(actorRole, input.role);
  const acc = await accountId();
  return tx(async (c) => {
    const row = await lockPendingRequest(c, id, acc);
    const user = await createUserWithHash(
      {
        login: row.login,
        passwordHash: row.password_hash,
        name: row.name,
        surname: row.surname,
        email: row.email ?? undefined,
        role: input.role,
        kind: input.kind,
      },
      { client: c },
    );
    const updated = await c.query(
      `UPDATE signup_requests
          SET status = 'approved', decided_by = $2, decided_at = now(), created_user_id = $3
        WHERE id = $1 AND account_id = $4 AND status = 'pending'
        RETURNING id`,
      [id, decidedBy, user.id, acc]
    );
    if ((updated.rowCount ?? updated.rows?.length ?? 0) === 0) {
      throw httpError(409, t('Заявка уже рассмотрена'));
    }
    return user;
  });
}

export async function rejectSignupRequest(
  id: number,
  reason: string | undefined,
  decidedBy: number
): Promise<SignupRequest> {
  const acc = await accountId();
  return tx(async (c) => {
    await lockPendingRequest(c, id, acc);
    const row = (await c.query(
      `UPDATE signup_requests
          SET status = 'rejected', decided_by = $2, decided_at = now(), reject_reason = $3
        WHERE id = $1 AND account_id = $4 AND status = 'pending'
        RETURNING id, login, name, surname, email, comment, status,
                  reject_reason AS "rejectReason",
                  created_at AS "createdAt", decided_at AS "decidedAt"`,
      [id, decidedBy, reason?.trim() || null, acc]
    )).rows[0] as (SignupRequest & { createdAt: Date; decidedAt: Date | null }) | undefined;
    if (!row) throw httpError(409, t('Заявка уже рассмотрена'));
    return {
      ...row,
      createdAt: row.createdAt.toISOString(),
      decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    };
  });
}
