import { beforeEach, describe, expect, it, vi } from 'vitest';
const { query, audit, transaction } = vi.hoisted(() => ({ query: vi.fn(), audit: vi.fn(), transaction: vi.fn() }));
vi.mock('./db.js', () => ({ tx: transaction }));
vi.mock('./permission-context.js', () => ({ auditPermissionChange: audit }));
import { changedSettingKeys, changeAccountSetting, saveAccountSetting } from './account-settings-audit.js';
const db = { query };
beforeEach(() => {
  vi.resetAllMocks();
  transaction.mockImplementation((fn) => fn(db));
  query.mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM accounts') ? [{ id: 1 }] : [] }));
});
describe('аудит общих настроек', () => {
  it('записывает изменение и аудит на одном соединении, не копирует секретные значения', async () => {
    await saveAccountSetting(1, 'test', { token: 'secret-token', template: 'private message' });
    expect(query.mock.calls[0]?.[0]).toContain('FOR UPDATE');
    expect(audit).toHaveBeenCalledWith('settings.changed', 'account-setting:test', { present: false }, { changedKeys: ['template', 'token'] }, db);
    expect(JSON.stringify(audit.mock.calls)).not.toContain('secret-token');
    expect(JSON.stringify(audit.mock.calls)).not.toContain('private message');
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO account_settings'))).toBe(true);
  });
  it('ошибка обязательного аудита отклоняет транзакцию', async () => {
    audit.mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(saveAccountSetting(1, 'test', { enabled: true })).rejects.toThrow('audit unavailable');
  });
  it('патч использует значение, прочитанное под блокировкой, и не пишет неизменившуюся настройку', async () => {
    query.mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM accounts') ? [{ id: 1 }] : [{ value: { a: true, b: 'preserved' } }] }));
    expect(await changeAccountSetting(1, 'test', (raw) => ({ ...(raw as object), a: false }))).toEqual({ a: false, b: 'preserved' });
    expect(audit.mock.calls[0]?.[3]).toEqual({ changedKeys: ['a'] });
    audit.mockClear(); query.mockClear();
    await saveAccountSetting(1, 'test', { a: true, b: 'preserved' });
    expect(audit).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('считает изменения массивов и объектов независимо от порядка ключей', () => {
    expect(changedSettingKeys({ a: [1], b: 2 }, { b: 2, a: [1] })).toEqual([]);
    expect(changedSettingKeys({ a: [1] }, { a: [2] })).toEqual(['a']);
    expect(changedSettingKeys([], [1])).toEqual(['$value']);
  });
});
