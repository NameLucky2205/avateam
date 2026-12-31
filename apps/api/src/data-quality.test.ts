import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  rightsOfViewer: vi.fn(),
  auditPermissionChange: vi.fn(),
  assertTaskDeadlines: vi.fn(),
}));

vi.mock('./db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: async <T>(fn: (c: { query: typeof mocks.txQuery }) => Promise<T>): Promise<T> => fn({ query: mocks.txQuery }),
}));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('./records.js', () => ({
  recordReadScopeSql: () => '',
  rightsOfViewer: mocks.rightsOfViewer,
}));
vi.mock('./permission-context.js', () => ({ auditPermissionChange: mocks.auditPermissionChange }));
vi.mock('./crm/duplicates.js', () => ({ listPossibleDuplicates: vi.fn() }));
vi.mock('./records/subtask-deadlines.js', () => ({ assertTaskDeadlines: mocks.assertTaskDeadlines }));

import { applyQualityFix, qualityFingerprint, type QualityRecord } from './data-quality.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rightsOfViewer.mockResolvedValue({ edit: true });
  mocks.assertTaskDeadlines.mockResolvedValue(undefined);
});

describe('подтверждение массового исправления', () => {
  const record: QualityRecord = { id: 1, title: 'Запись', objectTypeKey: 'task', objectTypeName: 'Задача', updatedAt: new Date('2026-10-29T00:00:00Z') };
  it('не принимает предпросмотр другого пользователя, операции или уже изменённой записи', () => {
    const value = qualityFingerprint(2, 'missing_due', { dueAt: '2026-11-01T00:00:00Z' }, [record]);
    expect(qualityFingerprint(3, 'missing_due', { dueAt: '2026-11-01T00:00:00Z' }, [record])).not.toBe(value);
    expect(qualityFingerprint(2, 'missing_assignee', { assigneeId: 2 }, [record])).not.toBe(value);
    expect(qualityFingerprint(2, 'missing_due', { dueAt: '2026-11-01T00:00:00Z' }, [{ ...record, updatedAt: new Date('2026-10-29T00:01:00Z') }])).not.toBe(value);
  });
});

describe('#612 массовые исправления центра качества пишут стандартные события истории для Обзора', () => {
  const viewer = { userId: 2, role: 'admin' as const, isStaff: true };
  const row: QualityRecord & { parentId: number | null } = {
    id: 42, parentId: null, title: 'Задача без срока', objectTypeKey: 'task', objectTypeName: 'Задача',
    updatedAt: new Date('2026-10-29T00:00:00Z'),
  };

  it('missing_assignee пишет system/assignee (added и removed для снятого auditor) рядом с data_quality', async () => {
    const actions: Array<{ sql: string; params?: unknown[] }> = [];
    mocks.poolQuery.mockResolvedValue({ rows: [{ id: 9 }] });
    mocks.txQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO record_actions')) actions.push({ sql, params });
      if (sql.includes("status='active'")) return { rows: [{ id: 9 }] };
      if (sql.includes('FOR UPDATE OF r')) return { rows: [row] };
      if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Пётр' }] };
      if (sql.includes("DELETE FROM record_assignees")) return { rows: [], rowCount: 1 };
      if (sql.includes('INSERT INTO record_assignees')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });

    const fp = qualityFingerprint(viewer.userId, 'missing_assignee', { assigneeId: 9 }, [row]);
    await expect(applyQualityFix(viewer, 'missing_assignee', [42], { assigneeId: 9 }, fp)).resolves.toEqual({ changed: 1 });

    const payloads = actions.map((a) => JSON.parse(String(a.params?.[a.params.length - 1])));
    expect(payloads).toContainEqual({ kind: 'assignee', action: 'removed', userId: 9, role: 'auditor', source: 'data_quality' });
    expect(payloads).toContainEqual({ kind: 'assignee', action: 'added', userId: 9, role: 'assignee', source: 'data_quality' });
    expect(payloads).toContainEqual({ kind: 'data_quality', check: 'missing_assignee', fix: { assigneeId: 9 } });
  });

  it('missing_due пишет field_change с dueAt old=null и new=ISO рядом с data_quality', async () => {
    const actions: Array<{ sql: string; params?: unknown[] }> = [];
    mocks.txQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO record_actions')) actions.push({ sql, params });
      if (sql.includes('FOR UPDATE OF r')) return { rows: [row] };
      if (sql.includes('UPDATE records SET due_at=$3')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });

    const dueAt = '2026-11-05T12:00:00+03:00';
    const fp = qualityFingerprint(viewer.userId, 'missing_due', { dueAt }, [row]);
    await expect(applyQualityFix(viewer, 'missing_due', [42], { dueAt }, fp)).resolves.toEqual({ changed: 1 });

    const fieldChange = actions.find((a) => a.sql.includes("'field_change'"));
    expect(fieldChange).toBeDefined();
    expect(JSON.parse(String(fieldChange?.params?.[2]))).toEqual({
      changes: [{ key: 'dueAt', label: 'Срок', old: null, new: '2026-11-05T09:00:00.000Z' }],
      source: 'data_quality',
    });
    const dqAction = actions.find((a) => a.sql.includes("'system'"));
    expect(dqAction).toBeDefined();
    expect(JSON.parse(String(dqAction?.params?.[3]))).toEqual({
      kind: 'data_quality', check: 'missing_due', fix: { dueAt },
    });
  });
});
