import type pg from 'pg';
import { bypassQuery, pool, runWithAccount } from '../db.js';
import { accountTimezone } from '../metamodel.js';
import { notifyMany } from '../notifications.js';
import { log } from '../logger.js';
import { formatKeyDate, KEY_NOTIFY_BEFORE_DAYS } from './key-expiry.js';
import { purgeExpiredIdempotencyKeys } from './idempotency.js';

/*
 * Предупреждение о скором конце срока API-ключа (№60679).
 *
 * За 7 дней до expires_at владелец ключа, ответственный за агента и
 * администраторы получают уведомление — один раз: отметка expiry_notified_at
 * ставится в той же транзакции, что и уведомление, и снимается только
 * продлением. Опрос cross-account (bypass), обработка — в контексте аккаунта,
 * как у напоминаний и SLA в worker.ts.
 */

const lg = log('api-keys');
const BATCH_LIMIT = 100;
/** Тип уведомления — по нему его можно заглушить в настройках уведомлений. */
export const KEY_EXPIRY_NOTIFICATION_TYPE = 'api_key';

interface DueKey {
  id: number; accountId: number; userId: number; name: string; expiresAt: Date;
}

/**
 * Кому сообщить: сам владелец ключа, человек, отвечающий за агента, и все
 * действующие владельцы/администраторы аккаунта. Агенты в адресатах-админах
 * не нужны: у них тоже роль администратора, но уведомления они не читают.
 */
async function recipientsFor(c: pg.PoolClient, key: DueKey): Promise<number[]> {
  const rows = (await c.query(
    `SELECT u.id FROM users u
      WHERE u.account_id = $1 AND u.status = 'active'
        AND (u.id = $2
             OR u.id = (SELECT agent_owner_id FROM users WHERE id = $2 AND account_id = $1)
             OR (u.role IN ('owner', 'admin') AND u.kind <> 'agent'))`,
    [key.accountId, key.userId]
  )).rows as { id: number }[];
  return rows.map((r) => Number(r.id));
}

async function ownerName(c: pg.PoolClient, userId: number): Promise<string> {
  const row = (await c.query(
    `SELECT NULLIF(trim(COALESCE(name, '') || ' ' || COALESCE(surname, '')), '') AS name, login
       FROM users WHERE id = $1`,
    [userId]
  )).rows[0] as { name: string | null; login: string } | undefined;
  return row?.name ?? row?.login ?? `#${userId}`;
}

/** Текст уведомления: чей ключ, до какой даты (с годом) и где продлить. */
export function keyExpiryText(keyName: string, owner: string, expiresOn: string): string {
  return `Ключ MCP «${keyName}» (${owner}) истекает ${expiresOn}. `
    + 'Продлите его в «Настройки → Доступ к API (MCP)» или в карточке агента, иначе доступ прекратится.';
}

/** Одна запись: блокировка, повторная проверка, уведомление, отметка. */
async function warnOne(key: DueKey): Promise<boolean> {
  return runWithAccount(key.accountId, async (): Promise<boolean> => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      // Повторная проверка под блокировкой: два прохода (второй инстанс,
      // долгий тик) не должны разослать одно предупреждение дважды.
      const fresh = (await c.query(
        `SELECT 1 FROM api_keys
          WHERE id = $1 AND expiry_notified_at IS NULL AND expires_at > now()
          FOR UPDATE`,
        [key.id]
      )).rowCount;
      if (!fresh) { await c.query('ROLLBACK'); return false; }
      const date = formatKeyDate(new Date(key.expiresAt), await accountTimezone());
      const text = keyExpiryText(key.name, await ownerName(c, key.userId), date);
      await notifyMany(key.accountId, await recipientsFor(c, key), KEY_EXPIRY_NOTIFICATION_TYPE, text, null, c);
      await c.query('UPDATE api_keys SET expiry_notified_at = now() WHERE id = $1', [key.id]);
      await c.query('COMMIT');
      return true;
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      lg.error({ err, keyId: key.id }, 'key expiry warning failed');
      return false;
    } finally {
      c.release();
    }
  });
}

/**
 * Проход проверки: ключи, которым осталось ≤7 дней и о которых ещё не
 * предупреждали. Уже истёкшие не трогаем — о них говорит отказ 401 и
 * подсветка в списке ключей. Сбой прохода не роняет воркер.
 */
export async function keyExpiryTick(): Promise<number> {
  try {
    const due = (await bypassQuery(
      `SELECT id, account_id AS "accountId", user_id AS "userId", name, expires_at AS "expiresAt"
         FROM api_keys
        WHERE expiry_notified_at IS NULL
          AND expires_at > now()
          AND expires_at <= now() + make_interval(days => $1)
        ORDER BY expires_at
        LIMIT $2`,
      [KEY_NOTIFY_BEFORE_DAYS, BATCH_LIMIT]
    )).rows as DueKey[];
    let sent = 0;
    for (const key of due) {
      if (await warnOne(key)) sent += 1;
    }
    if (sent) lg.info(`${sent} предупреждений о конце срока ключей разослано`);
    try {
      const purged = await purgeExpiredIdempotencyKeys(bypassQuery);
      if (purged) lg.info(`${purged} истёкших ключей повтора MCP удалено`);
    } catch (purgeErr) {
      lg.error({ err: purgeErr }, 'idempotency keys purge failed');
    }
    return sent;
  } catch (err) {
    lg.error({ err }, 'key expiry tick failed');
    return 0;
  }
}
