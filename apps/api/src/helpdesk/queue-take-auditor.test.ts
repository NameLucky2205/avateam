import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(async () => 1),
  setStatusInTransaction: vi.fn(async () => undefined),
  assigneeIdsOf: vi.fn(async (): Promise<number[]> => []),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: async <T>(fn: (c: { query: typeof mocks.query }) => Promise<T>): Promise<T> =>
    fn({ query: mocks.query }),
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../records.js', () => ({ setStatusInTransaction: mocks.setStatusInTransaction }));
vi.mock('./operators.js', () => ({
  assigneeIdsOf: mocks.assigneeIdsOf,
  lineOperators: vi.fn(async () => []),
  operatorLoads: vi.fn(async () => []),
}));
vi.mock('./settings.js', () => ({ getDistribution: vi.fn(async () => ({ mode: 'queue' })) }));
vi.mock('./routing.js', () => ({ getRoutingSettings: vi.fn(async () => ({ rules: [], operatorSkills: [], warningMinutes: 15 })) }));
vi.mock('../notifications.js', () => ({ notify: vi.fn(), notifyMany: vi.fn() }));

import { takeTicket } from './queue.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assigneeIdsOf.mockResolvedValue([]);
});

describe('takeTicket — запрет взятия обращения наблюдателем (#574)', () => {
  it('отклоняет наблюдателя записи (record_assignees.role = auditor) с 403 и не назначает исполнителем', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE OF r')) {
        return {
          rows: [{ title: 'Обращение', createdAt: new Date('2026-12-20T10:00:00Z'), takenAt: null, typeKey: 'ticket', legacy: false }],
          rowCount: 1,
        };
      }
      if (sql.includes('s.key AS "statusKey"')) {
        return { rows: [{ statusKey: 'new', statusName: 'Новое', active: true }], rowCount: 1 };
      }
      if (sql.includes("FROM record_assignees WHERE record_id = $1 AND user_id = $2 AND role = 'auditor'")) {
        return { rows: [{ '?column?': 1 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(takeTicket(42, { userId: 7, role: 'member' })).rejects.toMatchObject({ status: 403 });
    expect(mocks.assigneeIdsOf).not.toHaveBeenCalled();
    expect(mocks.setStatusInTransaction).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO record_assignees'))).toBe(false);
  });

  it('разрешает обычному сотруднику (не наблюдателю) взять ничьё обращение в работу', async () => {
    let statusKey = 'new';
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE OF r')) {
        return {
          rows: [{ title: 'Обращение', createdAt: new Date('2026-12-20T10:00:00Z'), takenAt: null, typeKey: 'ticket', legacy: false }],
          rowCount: 1,
        };
      }
      if (sql.includes('s.key AS "statusKey"')) {
        return { rows: [{ statusKey, statusName: statusKey === 'new' ? 'Новое' : 'В работе', active: true }], rowCount: 1 };
      }
      if (sql.includes("role = 'auditor'")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('RETURNING taken_at')) {
        return { rows: [{ taken_at: new Date('2026-12-20T10:02:00Z') }], rowCount: 1 };
      }
      if (sql.includes('FROM users WHERE id')) {
        return { rows: [{ name: 'Оператор' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    mocks.setStatusInTransaction.mockImplementation(async () => { statusKey = 'in_progress'; });

    const res = await takeTicket(42, { userId: 7, role: 'member' });
    expect(res).toMatchObject({ recordId: 42, takenBy: 7, alreadyTaken: false, statusKey: 'in_progress' });
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO record_assignees'))).toBe(true);
  });

  it('при взятии импортированного обращения Planfix фиксирует назначение в record_actions для нагрузки, не трогая taken_at (#566)', async () => {
    let statusKey = 'new';
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE OF r')) {
        return {
          rows: [{ title: 'Обращение из Planfix', createdAt: new Date('2025-01-10T10:00:00Z'), takenAt: null, typeKey: 'ticket', legacy: true }],
          rowCount: 1,
        };
      }
      if (sql.includes('s.key AS "statusKey"')) {
        return { rows: [{ statusKey, statusName: statusKey === 'new' ? 'Новое' : 'В работе', active: true }], rowCount: 1 };
      }
      if (sql.includes("role = 'auditor'")) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM users WHERE id')) return { rows: [{ name: 'Оператор' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    mocks.setStatusInTransaction.mockImplementation(async () => { statusKey = 'in_progress'; });

    const res = await takeTicket(99, { userId: 7, role: 'member' });
    expect(res).toMatchObject({ recordId: 99, takenBy: 7, reactionSeconds: null, alreadyTaken: false, statusKey: 'in_progress' });
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes('SET taken_at = now()'))).toBe(false);

    const assigneeAction = mocks.query.mock.calls.find(
      ([sql, params]) =>
        String(sql).includes('INSERT INTO record_actions')
        && Array.isArray(params)
        && typeof params[3] === 'string'
        && params[3].includes('"kind":"assignee"'),
    );
    expect(assigneeAction).toBeDefined();
    const payload = JSON.parse(String(assigneeAction![1][3])) as Record<string, unknown>;
    expect(payload).toEqual({ kind: 'assignee', action: 'added', userId: 7, role: 'assignee' });
  });
});
