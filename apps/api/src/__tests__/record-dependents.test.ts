import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  getRecord: vi.fn(),
  recordReadScopeSql: vi.fn(() => ''),
  accountId: vi.fn(async () => 7),
  readScopeOf: vi.fn(async () => ({ hiddenIds: [99] })),
  withRecordActor: vi.fn(async (_actorId: number | null | undefined, fn: () => Promise<unknown>) => fn()),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
}));
vi.mock('../metamodel.js', () => ({
  accountId: mocks.accountId,
}));
vi.mock('../dev/project-access.js', () => ({
  readScopeOf: mocks.readScopeOf,
}));
vi.mock('../records.js', () => ({
  getRecord: mocks.getRecord,
  recordReadScopeSql: mocks.recordReadScopeSql,
}));
vi.mock('../records/scope.js', () => ({
  withRecordActor: mocks.withRecordActor,
}));

import { recordDependents } from '../record-dependents.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountId.mockResolvedValue(7);
  mocks.readScopeOf.mockResolvedValue({ hiddenIds: [99] });
  mocks.recordReadScopeSql.mockReturnValue('');
});

describe('#605 recordDependents includes tickets linked via records.contact_id and enforces tenant/RBAC scope', () => {
  const viewer = { userId: 1, role: 'owner' as const, isStaff: true };

  it('wraps in withRecordActor, scopes r.account_id and ot.account_id to $2, passes readScopeOf, and returns linked tickets', async () => {
    mocks.getRecord.mockResolvedValueOnce({ id: 42, objectTypeKey: 'contact' });
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [
        {
          relation: 'counterparty',
          typeKey: 'ticket',
          typeName: 'Обращение',
          count: 2,
          samples: [
            { id: '101', title: 'Не работает вход' },
            { id: '102', title: 'Вопрос по оплате' },
          ],
        },
      ],
    });

    const result = await recordDependents(42, viewer);

    expect(mocks.withRecordActor).toHaveBeenCalledWith(viewer.userId, expect.any(Function));
    expect(mocks.readScopeOf).toHaveBeenCalledWith(viewer);
    expect(mocks.recordReadScopeSql).toHaveBeenCalledWith(viewer, [42, 7], { hiddenIds: [99] });

    const [sql, params] = mocks.poolQuery.mock.calls[0]!;
    expect(sql).toContain('r.counterparty_id = $1 OR r.contact_id = $1');
    expect(sql).toContain('r.account_id = $2');
    expect(sql).toContain('ot.account_id = $2');
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(params).toEqual([42, 7]);
    expect(result).toEqual({
      total: 2,
      groups: [
        {
          relation: 'counterparty',
          typeKey: 'ticket',
          typeName: 'Обращение',
          count: 2,
          samples: [
            { id: 101, title: 'Не работает вход' },
            { id: 102, title: 'Вопрос по оплате' },
          ],
        },
      ],
    });
  });

  it('throws 404 when record is not visible', async () => {
    mocks.getRecord.mockResolvedValueOnce(null);
    await expect(recordDependents(999, viewer)).rejects.toMatchObject({ status: 404 });
    expect(mocks.withRecordActor).toHaveBeenCalledWith(viewer.userId, expect.any(Function));
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });
});
