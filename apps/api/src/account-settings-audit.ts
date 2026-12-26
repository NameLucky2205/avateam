import { isDeepStrictEqual } from 'node:util';
import { tx, type Db } from './db.js';
import { auditPermissionChange } from './permission-context.js';

/** Только имена полей: значения могут содержать токены, шаблоны и личные данные. */
export function changedSettingKeys(before: unknown, after: unknown): string[] {
  if (isDeepStrictEqual(before, after)) return [];
  const object = (value: unknown): Record<string, unknown> | null =>
    value != null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const old = object(before), next = object(after);
  if (!old && !next) return ['$value'];
  return [...new Set([...Object.keys(old ?? {}), ...Object.keys(next ?? {})])]
    .filter((key) => !isDeepStrictEqual(old?.[key], next?.[key])).sort();
}

/** Изменение настройки и обязательная запись аудита в одной транзакции. */
export async function changeAccountSetting<T>(
  accountId: number, key: string, change: (before: unknown, db: Db) => T | Promise<T>,
): Promise<T> {
  return tx(async (db) => {
    // Блокировка аккаунта сериализует также первую вставку ещё отсутствующего ключа.
    const account = (await db.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [accountId])).rows[0];
    if (!account) throw Object.assign(new Error('Аккаунт не найден'), { status: 404 });
    const before = (await db.query('SELECT value FROM account_settings WHERE account_id=$1 AND key=$2 FOR UPDATE', [accountId, key])).rows[0]?.value;
    const after = await change(before, db);
    const changedKeys = changedSettingKeys(before, after);
    if (!changedKeys.length) return after;
    await db.query(`INSERT INTO account_settings(account_id,key,value) VALUES($1,$2,$3::jsonb)
      ON CONFLICT(account_id,key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()`, [accountId, key, JSON.stringify(after)]);
    await auditPermissionChange('settings.changed', `account-setting:${key}`, { present: before !== undefined }, { changedKeys }, db);
    return after;
  });
}

export async function saveAccountSetting<T>(accountId: number, key: string, value: T): Promise<T> {
  return changeAccountSetting(accountId, key, () => value);
}
