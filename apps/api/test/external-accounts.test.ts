import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import {
  createExternalAccount,
  listExternalAccounts,
  updateExternalAccount,
  type ExtViewer,
} from '../src/email/external-accounts.js';
import { decryptSecret } from '../src/security/crypto.js';

/**
 * Внешние SMTP-адреса сотрудников. Критично по безопасности: smtp_pass НИКОГДА не
 * должен попадать в ответ API (ни ключом, ни значением). Плюс: флаг isDefault
 * эксклюзивен по сотруднику, а update с пустым паролем не затирает сохранённый.
 * Работаем в контексте аккаунта по умолчанию (account 1) под временным MARK-юзером.
 */
const MARK = `EXT-${Date.now()}`;
let userId: number;
let viewer: ExtViewer;

const baseInput = {
  fromEmail: `${MARK}@test.local`,
  smtpHost: 'smtp.test.local',
  smtpUser: 'user1',
  smtpPass: 'super-secret-pass',
};

beforeAll(async () => {
  const acc = await accountId();
  userId = (
    await pool.query(
      `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Ext','Tester') RETURNING id`,
      [acc, `${MARK}-user`]
    )
  ).rows[0].id as number;
  viewer = { userId, role: 'member' };
});

describe('external-accounts: безопасность и default-логика', () => {
  it('smtp_pass отсутствует во ВСЕХ полях ответа (create + list)', async () => {
    const created = await createExternalAccount(viewer, { ...baseInput, fromName: 'Sec Test' });

    // Ни ключа пароля, ни самого значения пароля в объекте быть не должно.
    expect(Object.keys(created)).not.toContain('smtpPass');
    expect(Object.keys(created)).not.toContain('smtp_pass');
    expect(JSON.stringify(created)).not.toContain('super-secret-pass');

    const list = await listExternalAccounts(viewer);
    expect(JSON.stringify(list)).not.toContain('super-secret-pass');
    for (const item of list) {
      expect(Object.keys(item)).not.toContain('smtpPass');
      expect(Object.keys(item)).not.toContain('smtp_pass');
    }
  });

  it('create c isDefault=true снимает default у прочих адресов сотрудника', async () => {
    const first = await createExternalAccount(viewer, {
      ...baseInput,
      fromEmail: `${MARK}-d1@test.local`,
      isDefault: true,
    });
    const second = await createExternalAccount(viewer, {
      ...baseInput,
      fromEmail: `${MARK}-d2@test.local`,
      isDefault: true,
    });

    const list = await listExternalAccounts(viewer);
    const defaults = list.filter((a) => a.isDefault);
    expect(defaults.length).toBe(1); // ровно один default
    expect(defaults[0]!.id).toBe(second.id); // именно последний установленный
    expect(list.find((a) => a.id === first.id)?.isDefault).toBe(false); // у первого флаг снят
  });

  it('update с пустым паролем сохраняет старый smtp_pass', async () => {
    const created = await createExternalAccount(viewer, {
      ...baseInput,
      fromEmail: `${MARK}-u@test.local`,
      smtpPass: 'original-pass',
    });

    // update без пароля (пустая строка) — не должен затирать сохранённый пароль.
    await updateExternalAccount(viewer, created.id, {
      ...baseInput,
      fromEmail: `${MARK}-u@test.local`,
      smtpPass: '',
    });

    const acc = await accountId();
    const stored = (
      await pool.query(`SELECT smtp_pass FROM email_external_accounts WHERE id=$1 AND account_id=$2`, [
        created.id,
        acc,
      ])
    ).rows[0].smtp_pass as string;
    expect(decryptSecret(stored)).toBe('original-pass'); // старый пароль на месте
  });
});

afterAll(async () => {
  try {
    await pool.query(`DELETE FROM email_external_accounts WHERE from_email LIKE $1 || '%'`, [MARK]);
  } catch {
    /* ignore cleanup failure */
  }
  try {
    await pool.query(`DELETE FROM users WHERE login LIKE $1 || '%'`, [MARK]);
  } catch {
    /* ignore cleanup failure */
  }
  await pool.end();
});
