import { afterAll, describe, expect, it, vi } from 'vitest';
import { pool, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { saveAccountSetting } from '../src/account-settings-audit.js';
import * as permissionContext from '../src/permission-context.js';

// Живая изолированная БД CI: обязательный аудит откатывает саму настройку.
const key = `test.audit.${Date.now()}`;
const target = `account-setting:${key}`;
afterAll(async () => {
  vi.restoreAllMocks();
  const acc = await accountId();
  await runWithAccount(acc, async () => {
    await pool.query('DELETE FROM account_settings WHERE account_id=$1 AND key=$2', [acc, key]);
    await pool.query('DELETE FROM permission_audit WHERE account_id=$1 AND target=$2', [acc, target]);
  });
}, 60000);
describe('атомарность настройки и аудита (БД CI)', () => {
  it('сохраняет actor, исключает значения и откатывает настройку при отказе аудита', { timeout: 60000 }, async () => {
    const acc = await accountId();
    await runWithAccount(acc, async () => {
      const user = (await pool.query("SELECT id FROM users WHERE account_id=$1 AND status='active' ORDER BY id LIMIT 1", [acc])).rows[0];
      if (!user) throw new Error('Нужен активный пользователь в тестовой БД');
      await permissionContext.runWithPermissionRole(user.id, () => saveAccountSetting(acc, key, { token: 'old-secret-value' }));
      const first = (await pool.query('SELECT actor_id,after_value FROM permission_audit WHERE account_id=$1 AND target=$2 ORDER BY id DESC LIMIT 1', [acc, target])).rows[0];
      expect(Number(first.actor_id)).toBe(Number(user.id));
      expect(first.after_value).toEqual({ changedKeys: ['token'] });
      expect(JSON.stringify(first)).not.toContain('old-secret-value');
      const fail = vi.spyOn(permissionContext, 'auditPermissionChange').mockRejectedValueOnce(new Error('audit failure'));
      try {
        await expect(permissionContext.runWithPermissionRole(user.id, () => saveAccountSetting(acc, key, { token: 'new-secret-value' })))
          .rejects.toThrow('audit failure');
      } finally { fail.mockRestore(); }
      const value = (await pool.query('SELECT value FROM account_settings WHERE account_id=$1 AND key=$2', [acc, key])).rows[0]?.value;
      expect(value).toEqual({ token: 'old-secret-value' });
    });
  });
});
