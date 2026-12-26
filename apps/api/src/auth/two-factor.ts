import type { PoolClient } from 'pg';
import { bypassConnect, bypassQuery } from '../db.js';
import { decryptSecret, encryptSecret } from '../security/crypto.js';
import { verifyPassword } from './password.js';
import { createSession, type SessionUser } from './sessions.js';
import { matchingTotpStep, newRecoveryCodes, newTotpSecret, recoveryHash } from './totp.js';

const WINDOW_MS = 15 * 60_000;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
interface Identity { id: number; account_id: number; login: string; password_hash: string | null; status: string; }
interface Factor {
  secret_enc: string | null; pending_secret_enc: string | null; pending_expires_at: Date | null;
  enabled_at: Date | null; last_step: number; recovery_hashes: string[];
  failures: number; failure_window_at: Date | null;
}

// Один lock пользователя сериализует вход, подключение/отключение 2FA и расход
// кода. Включение отзывает старые сессии; параллельный вход не обойдёт новый фактор.
async function locked<T>(accountId: number, userId: number, action: (db: PoolClient, user: Identity, factor: Factor | undefined) => Promise<T>): Promise<T> {
  const db = await bypassConnect();
  try {
    await db.query('BEGIN');
    const user = (await db.query<Identity>(
      'SELECT id,account_id,login,password_hash,status FROM users WHERE id=$1 AND account_id=$2 FOR UPDATE', [userId, accountId]
    )).rows[0];
    if (!user || user.status !== 'active') throw fail(403, 'Учётная запись недоступна');
    const factor = (await db.query<Factor>('SELECT * FROM user_two_factor WHERE user_id=$1 AND account_id=$2', [userId, accountId])).rows[0];
    const result = await action(db, user, factor);
    await db.query('COMMIT');
    return result;
  } catch (e) { await db.query('ROLLBACK'); throw e; }
  finally { db.release(); }
}

function isLocked(f: Factor): boolean {
  return f.failures >= 10 && f.failure_window_at != null && Date.now() - new Date(f.failure_window_at).getTime() < WINDOW_MS;
}

async function checkFactor(db: PoolClient, user: Identity, f: Factor, code: string): Promise<boolean> {
  if (isLocked(f)) return false;
  const step = f.secret_enc ? matchingTotpStep(decryptSecret(f.secret_enc), code, Number(f.last_step)) : null;
  const hash = /^[a-f\d\s-]{32,48}$/i.test(code) ? recoveryHash(code) : '';
  const recovery = hash && f.recovery_hashes.includes(hash);
  if (step == null && !recovery) {
    // Не бросаем внутри транзакции: неудачная попытка должна сохраниться.
    await db.query(`UPDATE user_two_factor SET
      failures=CASE WHEN failure_window_at > now()-interval '15 minutes' THEN failures+1 ELSE 1 END,
      failure_window_at=CASE WHEN failure_window_at > now()-interval '15 minutes' THEN failure_window_at ELSE now() END
      WHERE user_id=$1 AND account_id=$2`, [user.id, user.account_id]);
    return false;
  }
  await db.query(`UPDATE user_two_factor SET last_step=$3,
    recovery_hashes=array_remove(recovery_hashes,$4), failures=0, failure_window_at=NULL
    WHERE user_id=$1 AND account_id=$2`, [user.id, user.account_id, step ?? f.last_step, hash]);
  return true;
}

export async function twoFactorStatus(auth: SessionUser): Promise<{ enabled: boolean; recoveryCodesLeft: number }> {
  const row = (await bypassQuery('SELECT enabled_at,cardinality(recovery_hashes) AS count FROM user_two_factor WHERE user_id=$1 AND account_id=$2', [auth.userId, auth.accountId])).rows[0];
  return { enabled: !!row?.enabled_at, recoveryCodesLeft: row?.enabled_at ? Number(row.count) : 0 };
}

/** Пароль проверен маршрутом; при его параллельной смене сверяем заново. */
export async function finishPasswordLogin(input: {
  accountId: number; userId: number; verifiedHash: string | null; password: string;
  code: string; ip: string; userAgent: string | null;
}): Promise<{ kind: 'required' | 'invalid' | 'locked' } | { kind: 'success'; token: string }> {
  return locked(input.accountId, input.userId, async (db, user, factor) => {
    if (user.password_hash !== input.verifiedHash && !(await verifyPassword(input.password, user.password_hash))) return { kind: 'invalid' };
    if (factor?.enabled_at) {
      if (isLocked(factor)) return { kind: 'locked' };
      if (!input.code) return { kind: 'required' };
      if (!(await checkFactor(db, user, factor, input.code))) return { kind: 'invalid' };
    }
    return { kind: 'success', token: await createSession(user.account_id, user.id, input.userAgent, input.ip, db) };
  });
}

export async function beginTwoFactor(auth: SessionUser, password: string): Promise<{ secret: string }> {
  return locked(auth.accountId, auth.userId, async (db, user, factor) => {
    if (!(await verifyPassword(password, user.password_hash))) throw fail(400, 'Текущий пароль неверен');
    if (factor?.enabled_at) throw fail(409, 'Двухфакторный вход уже включён');
    const secret = newTotpSecret();
    await db.query(`INSERT INTO user_two_factor(user_id,account_id,pending_secret_enc,pending_expires_at)
      VALUES($1,$2,$3,now()+interval '10 minutes') ON CONFLICT(user_id) DO UPDATE
      SET pending_secret_enc=EXCLUDED.pending_secret_enc,pending_expires_at=EXCLUDED.pending_expires_at,
          failures=0,failure_window_at=NULL`, [user.id, user.account_id, encryptSecret(secret)]);
    return { secret };
  });
}

export async function confirmTwoFactor(auth: SessionUser, password: string, code: string): Promise<{ recoveryCodes: string[] }> {
  const result = await locked(auth.accountId, auth.userId, async (db, user, factor) => {
    if (!(await verifyPassword(password, user.password_hash))) throw fail(400, 'Текущий пароль неверен');
    if (!factor?.pending_secret_enc || !factor.pending_expires_at || new Date(factor.pending_expires_at).getTime() <= Date.now() || factor.enabled_at) throw fail(400, 'Настройка истекла — начните заново');
    if (isLocked(factor)) return null;
    const step = matchingTotpStep(decryptSecret(factor.pending_secret_enc), code, -1);
    if (step == null) {
      await checkFactor(db, user, { ...factor, secret_enc: factor.pending_secret_enc }, code);
      return null;
    }
    const recoveryCodes = newRecoveryCodes();
    await db.query(`UPDATE user_two_factor SET secret_enc=pending_secret_enc,pending_secret_enc=NULL,
      pending_expires_at=NULL,enabled_at=now(),last_step=$3,recovery_hashes=$4,failures=0,failure_window_at=NULL
      WHERE user_id=$1 AND account_id=$2`, [user.id, user.account_id, step, recoveryCodes.map(recoveryHash)]);
    await db.query('DELETE FROM sessions WHERE user_id=$1 AND account_id=$2 AND id<>$3', [user.id, user.account_id, auth.sessionId]);
    return { recoveryCodes };
  });
  if (!result) throw fail(400, 'Код неверен или попытки временно ограничены');
  return result;
}

export async function disableTwoFactor(auth: SessionUser, password: string, code: string): Promise<void> {
  const ok = await locked(auth.accountId, auth.userId, async (db, user, factor) => {
    if (!(await verifyPassword(password, user.password_hash))) throw fail(400, 'Текущий пароль неверен');
    if (!factor?.enabled_at) throw fail(400, 'Двухфакторный вход не включён');
    if (!(await checkFactor(db, user, factor, code))) return false;
    await db.query('DELETE FROM user_two_factor WHERE user_id=$1 AND account_id=$2', [user.id, user.account_id]);
    await db.query('DELETE FROM sessions WHERE user_id=$1 AND account_id=$2 AND id<>$3', [user.id, user.account_id, auth.sessionId]);
    return true;
  });
  if (!ok) throw fail(400, 'Код неверен или попытки временно ограничены');
}
