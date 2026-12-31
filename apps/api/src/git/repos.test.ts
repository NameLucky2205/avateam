import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  txRollbacks: 0,
  txCalls: 0,
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: async <T>(fn: (db: { query: typeof mocks.txQuery }) => Promise<T>): Promise<T> => {
    mocks.txCalls += 1;
    try {
      return await fn({ query: mocks.txQuery });
    } catch (err) {
      mocks.txRollbacks += 1;
      throw err;
    }
  },
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../security/crypto.js', () => ({
  encryptSecret: (v: string) => `enc:${v}`,
  decryptSecret: (v: string) => v.replace(/^enc:/, ''),
}));
vi.mock('../logger.js', () => ({ log: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }) }));

import { updateRepo } from './repos.js';

const existingRepo = {
  id: 2,
  provider: 'gitlab',
  base_url: 'https://git.example.com',
  project_path: 'team/service-b',
  external_id: null,
  default_branch: 'main',
  title: 'Service B',
  is_primary: false,
  signing_secret_enc: '',
  token_secret_enc: '',
};

describe('#647 · updateRepo обновляет is_primary и поля репозитория в одной транзакции', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.txRollbacks = 0;
    mocks.txCalls = 0;
  });

  it('при ошибке уникальности 23505 откатывает транзакцию (сброс is_primary не фиксируется) и отдаёт 409', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [existingRepo] }) // SELECT ... FOR UPDATE
      .mockResolvedValueOnce({ rows: [] }) // UPDATE git_repos SET is_primary = false
      .mockRejectedValueOnce(Object.assign(new Error('duplicate'), { code: '23505', constraint: 'uq_git_repos_location' }));

    await expect(
      updateRepo(2, { isPrimary: true, projectPath: 'team/service-a' }),
    ).rejects.toMatchObject({ status: 409, message: 'Такой репозиторий уже есть' });

    expect(mocks.txCalls).toBe(1);
    expect(mocks.txRollbacks).toBe(1);
    expect(mocks.txQuery).toHaveBeenCalledTimes(4);
    expect(String(mocks.txQuery.mock.calls[0]?.[0])).toContain('pg_advisory_xact_lock');
    expect(String(mocks.txQuery.mock.calls[1]?.[0])).toContain('FOR UPDATE');
    expect(String(mocks.txQuery.mock.calls[2]?.[0])).toContain('SET is_primary = false');
    expect(String(mocks.txQuery.mock.calls[3]?.[0])).toContain('RETURNING');
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });

  it('если репозиторий не найден (или удалён параллельно), возвращает 404 до сброса чужого is_primary', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [] }); // SELECT ... FOR UPDATE → нет строки

    await expect(updateRepo(999, { isPrimary: true })).rejects.toMatchObject({ status: 404 });
    expect(mocks.txCalls).toBe(1);
    expect(mocks.txRollbacks).toBe(1);
    expect(mocks.txQuery).toHaveBeenCalledTimes(2);
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });

  it('успешно фиксирует все запросы в одной транзакции и возвращает обновлённый репозиторий через RETURNING', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [existingRepo] }) // SELECT ... FOR UPDATE
      .mockResolvedValueOnce({ rows: [] }) // UPDATE git_repos SET is_primary = false
      .mockResolvedValueOnce({ rows: [{ ...existingRepo, is_primary: true, title: 'Main Repo' }] }); // UPDATE ... RETURNING

    const updated = await updateRepo(2, { isPrimary: true, title: 'Main Repo' });
    expect(updated.isPrimary).toBe(true);
    expect(updated.title).toBe('Main Repo');
    expect(mocks.txCalls).toBe(1);
    expect(mocks.txRollbacks).toBe(0);
    expect(mocks.txQuery).toHaveBeenCalledTimes(4);
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });
});
