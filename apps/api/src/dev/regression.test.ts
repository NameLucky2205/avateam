// Чистые модульные тесты защиты видимости при регистрации регрессии (GitLab #764).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  txQuery: vi.fn(),
  emit: vi.fn(),
  accountId: vi.fn(),
  can: vi.fn(),
  assertMayChangeTask: vi.fn(),
  recordReadScopeSql: vi.fn(),
  setStatusInTransaction: vi.fn(),
  teamForNewRecord: vi.fn(),
  releaseHeads: vi.fn(),
  releasesOfTasks: vi.fn(),
  readScopeForRecords: vi.fn(),
  projectForRecordClone: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));
vi.mock('../events.js', () => ({ emit: mocks.emit }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../records.js', () => ({
  assertMayChangeTask: mocks.assertMayChangeTask,
  recordReadScopeSql: mocks.recordReadScopeSql,
  setStatusInTransaction: mocks.setStatusInTransaction,
}));
vi.mock('../teams.js', () => ({ teamForNewRecord: mocks.teamForNewRecord }));
vi.mock('./product-releases.js', () => ({
  releaseHeads: mocks.releaseHeads,
  releasesOfTasks: mocks.releasesOfTasks,
}));
vi.mock('./project-access.js', () => ({
  readScopeForRecords: mocks.readScopeForRecords,
  projectForRecordClone: mocks.projectForRecordClone,
}));

import { reportTaskRegression } from './regression.js';

const staffViewer: Viewer = { userId: 10, role: 'member', isStaff: true };

function closedTaskRow(over: Record<string, unknown> = {}) {
  return {
    id: '500',
    title: 'Секретная фича оплаты',
    objectTypeId: '2',
    statusSetId: '1',
    statusKey: 'done',
    statusActive: false,
    projectId: null,
    teamId: '3',
    counterpartyId: '40',
    contactId: '41',
    data: { severity: 'P2', component: 'billing' },
    ...over,
  };
}

describe('dev/regression (#764): наследование закрытого проекта при create_bug', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.can.mockResolvedValue(true);
    mocks.readScopeForRecords.mockResolvedValue({ hiddenIds: [] });
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.releasesOfTasks.mockResolvedValue(new Map());
    mocks.teamForNewRecord.mockResolvedValue(3);
    mocks.emit.mockResolvedValue(undefined);
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => unknown) => fn({ query: mocks.txQuery }));
    mocks.txQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  });

  it('подставляет закрытый проект с доски или от родителя вместо NULL при создании бага в Разбор', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [closedTaskRow({ projectId: null })] });
    mocks.projectForRecordClone.mockResolvedValueOnce(900);
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '11', timeLimit: null }] }) // initialStatus
      .mockResolvedValueOnce({ rows: [{ id: '777' }] }) // INSERT records
      .mockResolvedValueOnce({ rows: [] }) // INSERT dev_intake_state
      .mockResolvedValueOnce({ rows: [] }) // INSERT record_pages
      .mockResolvedValueOnce({ rows: [{ id: '888' }] }) // INSERT record_links
      .mockResolvedValueOnce({ rows: [] }) // record_actions newTask
      .mockResolvedValueOnce({ rows: [] }); // record_actions origTask

    const result = await reportTaskRegression(
      500,
      { mode: 'create_bug', destination: 'intake', description: 'Сломалось на проде' },
      staffViewer,
    );

    expect(result).toMatchObject({ mode: 'create_bug', recordId: 777, originalTaskId: 500, linkId: 888 });
    // parentId у нового бага нет — передаём null, чтобы ограничения от parent_id/досок исходной задачи перенеслись в project_id.
    expect(mocks.projectForRecordClone).toHaveBeenCalledWith(500, { projectId: null, parentId: null });

    const insertCall = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO records'));
    expect(insertCall?.[1]?.[4]).toBe(900);
  });

  it('использует унаследованный закрытый проект и для размещения в бэклоге', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [closedTaskRow({ projectId: null })] });
    mocks.projectForRecordClone.mockResolvedValueOnce(901);
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '11', timeLimit: null }] }) // initialStatus
      .mockResolvedValueOnce({ rows: [{ id: '778' }] }) // INSERT records
      .mockResolvedValueOnce({ rows: [] }) // INSERT dev_intake_state (accepted)
      .mockResolvedValueOnce({ rows: [{ boardId: '50', columnId: '51' }] }) // backlogCol
      .mockResolvedValueOnce({ rows: [] }) // INSERT record_locations
      .mockResolvedValueOnce({ rows: [{ id: '889' }] }) // INSERT record_links
      .mockResolvedValueOnce({ rows: [] }) // record_actions newTask
      .mockResolvedValueOnce({ rows: [] }); // record_actions origTask

    await reportTaskRegression(500, { mode: 'create_bug', destination: 'backlog' }, staffViewer);

    const insertRec = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO records'));
    expect(insertRec?.[1]?.[4]).toBe(901);
    const backlogLookup = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('FROM boards b'));
    expect(backlogLookup?.[1]).toEqual([1, 901]);
    const locInsert = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO record_locations'));
    expect(locInsert?.[1]).toEqual([1, 778, 50, 51]);
  });

  it('передаёт прямой projectId исходной задачи в projectForRecordClone и сохраняет его', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [closedTaskRow({ projectId: '55' })] });
    mocks.projectForRecordClone.mockResolvedValueOnce(55);
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '11', timeLimit: null }] })
      .mockResolvedValueOnce({ rows: [{ id: '779' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: '890' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await reportTaskRegression(500, { mode: 'create_bug' }, staffViewer);

    expect(mocks.projectForRecordClone).toHaveBeenCalledWith(500, { projectId: 55, parentId: null });
    const insertRec = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO records'));
    expect(insertRec?.[1]?.[4]).toBe(55);
  });

  it('отказывает с 403 и не создаёт запись, если задача связана с несколькими закрытыми проектами', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [closedTaskRow({ projectId: '55' })] });
    mocks.projectForRecordClone.mockRejectedValueOnce(
      Object.assign(
        new Error('Задача связана с несколькими закрытыми проектами — её нельзя копировать без сохранения всех прав'),
        { status: 403 },
      ),
    );

    await expect(reportTaskRegression(500, { mode: 'create_bug' }, staffViewer)).rejects.toMatchObject({ status: 403 });
    expect(mocks.tx).not.toHaveBeenCalled();
    expect(mocks.txQuery).not.toHaveBeenCalled();
  });
});
