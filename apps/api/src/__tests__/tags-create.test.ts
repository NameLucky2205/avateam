import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: vi.fn(),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));

import { createTag } from '../tags.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('#609 createTag rejects duplicates instead of overwriting', () => {
  it('inserts new tag using ON CONFLICT DO NOTHING and returns created tag', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{ id: 10, name: 'Фронтенд', color: '#3d85c6' }],
      rowCount: 1,
    });

    const created = await createTag({ name: '  Фронтенд  ', color: '#3D85C6' });

    expect(created).toEqual({ id: 10, name: 'Фронтенд', color: '#3d85c6', usage: 0 });
    const [sql, params] = mocks.poolQuery.mock.calls[0]!;
    expect(sql).toContain('ON CONFLICT (account_id, name) DO NOTHING');
    expect(sql).not.toContain('DO UPDATE');
    expect(params).toEqual([1, 'Фронтенд', '#3d85c6']);
  });

  it('throws 409 tag_exists when tag with the same name already exists', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    await expect(createTag({ name: 'В работе', color: '#ff0000' })).rejects.toMatchObject({
      status: 409,
      code: 'tag_exists',
      message: 'Тег «В работе» уже существует',
    });
  });

  it('throws 400 when name is not a string or is empty', async () => {
    await expect(createTag({ name: 123 })).rejects.toMatchObject({ status: 400 });
    await expect(createTag({ name: '   ' })).rejects.toMatchObject({ status: 400 });
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });
});
