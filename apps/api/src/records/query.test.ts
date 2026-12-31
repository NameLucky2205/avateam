import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountTimezone: vi.fn(async () => 'Asia/Yakutsk'),
  getObjectTypeByKey: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({
  accountId: async () => 1,
  accountTimezone: mocks.accountTimezone,
  getObjectTypeByKey: mocks.getObjectTypeByKey,
}));
vi.mock('../permissions.js', () => ({
  can: async () => true,
  fieldRuleCache: () => async () => [],
  applyFieldViewRules: (_rules: unknown, data: unknown) => data,
  assertFieldsViewable: async () => {},
  hiddenFieldKeys: async () => new Set<string>(),
}));
vi.mock('../dev/project-access.js', () => ({
  readScopeOf: async () => ({ hiddenIds: [] }),
}));
vi.mock('./scope.js', () => ({
  LIST_SELECT: 'SELECT r.id FROM records r',
  recordReadScopeSql: () => '',
  recordSelectForViewer: (sel: string) => sel,
  withRecordActor: (_id: number, fn: () => unknown) => fn(),
}));
vi.mock('./assignees.js', () => ({ assigneesOfMany: async () => new Map() }));
vi.mock('../helpdesk/reply-access.js', () => ({ addTicketReplyAccess: async () => {} }));

import { buildSearchWhere, countRecordsByBuckets } from './query.js';

const viewer = { userId: 7, role: 'admin' as const, isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
  mocks.getObjectTypeByKey.mockResolvedValue({
    id: 42,
    key: 'deal',
    fields: [
      { key: 'tags', name: 'Теги', type: 'multilist' },
      { key: 'meeting_at', name: 'Встреча', type: 'datetime' },
    ],
  });
});

describe('records/query.ts — передача { timeZone, fieldTypes } в compileFilter', () => {
  it('buildSearchWhere передаёт fieldTypes (multilist, datetime) и accountTimezone() в compileFilter', async () => {
    const params: unknown[] = [];
    const built = await buildSearchWhere(viewer, {
      objectTypeKey: 'deal',
      filter: {
        logic: 'AND',
        items: [
          { field: 'data.tags', op: 'eq', value: 'vip' },
          { field: 'data.meeting_at', op: 'eq', value: '2026-12-27' },
        ],
      },
    }, params);

    expect(built).not.toBeNull();
    expect(mocks.accountTimezone).toHaveBeenCalledTimes(1);
    expect(built!.sql).toContain("jsonb_typeof(r.data->'tags') = 'array'");
    expect(built!.sql).toContain("CASE WHEN r.data->>'meeting_at' ~ ");
    expect(built!.sql).toContain('::timestamptz END >=');
    // Asia/Yakutsk = UTC+9: 2026-12-27 это [2026-12-26T15:00:00.000Z, 2026-12-27T15:00:00.000Z)
    expect(params).toContain('2026-12-26T15:00:00.000Z');
    expect(params).toContain('2026-12-27T15:00:00.000Z');
  });

  it('countRecordsByBuckets передаёт { timeZone, fieldTypes } в compileFilter корзин', async () => {
    mocks.accountTimezone.mockResolvedValue('Europe/Moscow');
    mocks.query.mockResolvedValueOnce({ rows: [{ total: 3, b0: 1, b1: 2 }] });

    const res = await countRecordsByBuckets(viewer, {
      objectTypeKey: 'deal',
      buckets: {
        vip: { logic: 'AND', items: [{ field: 'data.tags', op: 'eq', value: 'vip' }] },
        todayMeetings: { logic: 'AND', items: [{ field: 'data.meeting_at', op: 'lte', value: '2026-12-27' }] },
      },
    });

    expect(res).toEqual({ total: 3, counts: { vip: 1, todayMeetings: 2 } });
    expect(mocks.accountTimezone).toHaveBeenCalledTimes(1);
    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("jsonb_typeof(r.data->'tags') = 'array'");
    expect(sql).toContain("CASE WHEN r.data->>'meeting_at' ~ ");
    expect(params).toContain('2026-12-27T21:00:00.000Z');
  });
});
