import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  can: vi.fn(),
  assertCanEditFields: vi.fn(),
  saveRecordPage: vi.fn(),
  assertProjectAccess: vi.fn(),
  assertMayChangeTask: vi.fn(),
  createRecord: vi.fn(),
  recordReadScopeSql: vi.fn(),
  readScopeOf: vi.fn(),
  readScopeForRecords: vi.fn(),
  projectKeysOfRecords: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permissions.js', () => ({
  can: mocks.can,
  assertCanEditFields: mocks.assertCanEditFields,
}));
vi.mock('../record-page/model.js', () => ({ saveRecordPage: mocks.saveRecordPage }));
vi.mock('../records.js', () => ({
  assertMayChangeTask: mocks.assertMayChangeTask,
  createRecord: mocks.createRecord,
  recordReadScopeSql: mocks.recordReadScopeSql,
}));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
  readScopeOf: mocks.readScopeOf,
  readScopeForRecords: mocks.readScopeForRecords,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  projectTaskKey: (id: number, key?: string | null) => `${key || 'AVA'}-${id}`,
}));

import {
  createDevIncident,
  deleteDevIncident,
  listDevIncidents,
  spawnDevIncidentTask,
  updateDevIncident,
} from './incidents.js';

const staffViewer = { userId: 5, role: 'member' as const, isStaff: true };
const externalViewer = { userId: 9, role: 'member' as const, isStaff: false };

function rawRow(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    projectId: 62459,
    projectName: 'Team ERP',
    title: '502 при выкладке API',
    severity: 'P0',
    status: 'resolved',
    startedAt: '2026-12-15T10:00:00.000Z',
    resolvedAt: '2026-12-15T10:40:00.000Z',
    impact: 'Не сохранялись карточки',
    affected: 'Все сотрудники',
    rootCause: 'Не прошла миграция индекса',
    lesson: 'Проверять миграции на staging',
    deploymentId: 77,
    deployRef: 'v0.14.0',
    fixRecordId: 501,
    postmortemRecordId: 502,
    authorId: 5,
    authorName: 'Антон',
    createdAt: '2026-12-15T10:05:00.000Z',
    updatedAt: '2026-12-15T10:45:00.000Z',
    ...over,
  };
}

describe('dev/incidents (#448)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.can.mockResolvedValue(true);
    mocks.assertCanEditFields.mockResolvedValue(undefined);
    mocks.saveRecordPage.mockResolvedValue(undefined);
    mocks.assertProjectAccess.mockResolvedValue(undefined);
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.readScopeOf.mockResolvedValue(undefined);
    mocks.readScopeForRecords.mockResolvedValue(undefined);
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[501, 'ERP'], [502, 'ERP']]));
  });

  it('не пускает внешних пользователей', async () => {
    await expect(listDevIncidents(externalViewer)).rejects.toMatchObject({ status: 403 });
  });

  it('возвращает список сбоев со сводкой MTTR (до LIMIT), выкладкой и только видимыми задачами', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [rawRow()] })
      .mockResolvedValueOnce({
        rows: [{ total: 150, open: 2, mitigated: 1, resolved: 147, avgMttrMinutes: 42, medianMttrMinutes: 35 }],
      })
      .mockResolvedValueOnce({
        rows: [{
          id: 77, repoId: 3, repoName: 'avateam', environment: 'production',
          ref: 'main', sha: 'abcdef1234', status: 'success', deployedAt: '2026-12-15T09:50:00.000Z',
        }],
      })
      .mockResolvedValueOnce({
        rows: [{ id: 501, title: 'Починить миграцию', statusName: 'Выполнена', statusActive: false }],
      });

    const res = await listDevIncidents(staffViewer, { projectId: 62459 });
    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(62459, staffViewer);
    expect(mocks.readScopeForRecords).toHaveBeenCalledWith(staffViewer, [501, 502]);
    expect(res.summary).toEqual({
      total: 150,
      open: 2,
      mitigated: 1,
      resolved: 147,
      avgMttrMinutes: 42,
      medianMttrMinutes: 35,
    });
    expect(res.items[0]!.deployment?.environment).toBe('production');
    expect(res.items[0]!.fixTask?.key).toBe('ERP-501');
    expect(res.items[0]!.postmortemRecordId).toBeNull();
    expect(res.items[0]!.postmortemTask).toBeNull();
    expect(res.items[0]!.canDelete).toBe(true);
  });

  it('fail-closed: отклоняет выкладку, не привязанную к репозиториям проекта', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    await expect(createDevIncident({
      projectId: 62459,
      title: 'Сбой',
      severity: 'P1',
      status: 'open',
      impact: '',
      affected: '',
      rootCause: '',
      lesson: '',
      deploymentId: 999,
      deployRef: '',
    }, staffViewer)).rejects.toMatchObject({ status: 400 });
  });

  it('гарантирует согласованность status и resolvedAt при создании и обновлении', async () => {
    await expect(createDevIncident({
      projectId: 62459,
      title: 'Сбой',
      severity: 'P1',
      status: 'resolved',
      startedAt: '2026-12-15T12:00:00.000Z',
      resolvedAt: '2026-12-15T11:00:00.000Z',
      impact: '',
      affected: '',
      rootCause: '',
      lesson: '',
      deployRef: '',
    }, staffViewer)).rejects.toMatchObject({ status: 400 });

    // Перевод в open принудительно очищает resolvedAt, даже если передана дата.
    mocks.query
      .mockResolvedValueOnce({ rows: [rawRow({ deploymentId: null, fixRecordId: null, postmortemRecordId: null })] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [rawRow({ status: 'open', resolvedAt: null, deploymentId: null, fixRecordId: null, postmortemRecordId: null })] });

    const reopened = await updateDevIncident(1, { status: 'open', resolvedAt: '2026-12-15T10:40:00.000Z' }, staffViewer);
    expect(reopened.status).toBe('open');
    expect(reopened.resolvedAt).toBeNull();
    const updateCall = mocks.query.mock.calls[1]![1] as unknown[];
    expect(updateCall[6]).toBeNull();
  });

  it('spawnDevIncidentTask создаёт dev-задачу с _dev: true, пишет record_pages и чистит дубль при гонке', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [rawRow({ fixRecordId: null, postmortemRecordId: null })] });
    mocks.createRecord.mockResolvedValueOnce({ id: 901 });
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 1 }] }) // атомарный UPDATE ... AND fix_record_id IS NULL
      .mockResolvedValueOnce({ rows: [rawRow({ fixRecordId: 901, postmortemRecordId: null, deploymentId: null })] })
      .mockResolvedValueOnce({ rows: [{ id: 901, title: 'Исправление сбоя: 502', statusName: 'Новая', statusActive: true }] });
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[901, 'ERP']]));

    const res = await spawnDevIncidentTask(1, 'fix', undefined, staffViewer);
    expect(res.taskId).toBe(901);
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        objectTypeKey: 'task',
        projectId: 62459,
        data: expect.objectContaining({ _dev: true, severity: 'P0' }),
      }),
      5,
    );
    expect(mocks.saveRecordPage).toHaveBeenCalledWith(901, expect.stringContaining('Сбой #1'), 5);

    // Гонка: UPDATE вернул rowCount=0 → мягкое удаление осиротевшей задачи и 409.
    mocks.query.mockResolvedValueOnce({ rows: [rawRow({ fixRecordId: null, postmortemRecordId: null })] });
    mocks.createRecord.mockResolvedValueOnce({ id: 902 });
    mocks.query
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // гонка
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // soft-delete 902

    await expect(spawnDevIncidentTask(1, 'fix', undefined, staffViewer)).rejects.toMatchObject({ status: 409 });
    expect(mocks.query).toHaveBeenLastCalledWith(
      'UPDATE records SET deleted_at = now(), updated_at = now() WHERE id = $1 AND account_id = $2',
      [902, 1],
    );
  });

  it('deleteDevIncident запрещает чужому обычному участнику удалять чужой сбой', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [rawRow({ authorId: 99 })] });
    await expect(deleteDevIncident(1, staffViewer)).rejects.toMatchObject({ status: 403 });
  });
});
