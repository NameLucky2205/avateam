import { describe, expect, it, vi } from 'vitest';
vi.mock('./db.js', () => ({ pool: {}, tx: vi.fn() }));
vi.mock('./metamodel.js', () => ({ accountId: vi.fn() }));
vi.mock('./records.js', () => ({ recordReadScopeSql: vi.fn(), rightsOfViewer: vi.fn() }));
vi.mock('./permission-context.js', () => ({ auditPermissionChange: vi.fn() }));
vi.mock('./crm/duplicates.js', () => ({ listPossibleDuplicates: vi.fn() }));
import { qualityFingerprint, type QualityRecord } from './data-quality.js';

describe('подтверждение массового исправления', () => {
  const record: QualityRecord = { id: 1, title: 'Запись', objectTypeKey: 'task', objectTypeName: 'Задача', updatedAt: new Date('2026-10-29T00:00:00Z') };
  it('не принимает предпросмотр другого пользователя, операции или уже изменённой записи', () => {
    const value = qualityFingerprint(2, 'missing_due', { dueAt: '2026-11-01T00:00:00Z' }, [record]);
    expect(qualityFingerprint(3, 'missing_due', { dueAt: '2026-11-01T00:00:00Z' }, [record])).not.toBe(value);
    expect(qualityFingerprint(2, 'missing_assignee', { assigneeId: 2 }, [record])).not.toBe(value);
    expect(qualityFingerprint(2, 'missing_due', { dueAt: '2026-11-01T00:00:00Z' }, [{ ...record, updatedAt: new Date('2026-10-29T00:01:00Z') }])).not.toBe(value);
  });
});
