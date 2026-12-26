import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  can: vi.fn(),
  getRecord: vi.fn(),
  isRecordAuditor: vi.fn(),
  assertMayChangeTask: vi.fn(),
  assertMayHandleTicket: vi.fn(),
  assertAssignableUsers: vi.fn(),
  assertBoardAccess: vi.fn(),
  assertColumnAccess: vi.fn(),
  moveRecord: vi.fn(),
  setStatusClosingChildren: vi.fn(),
  assertLinkEndpointEditable: vi.fn(),
  assertBoardManage: vi.fn(),
  setEstimate: vi.fn(),
  readBacklog: vi.fn(),
  readBacklogArchive: vi.fn(),
  reorderBacklog: vi.fn(),
  listBoardSprints: vi.fn(),
  createBoardSprint: vi.fn(),
  updateBoardSprint: vi.fn(),
  startBoardSprint: vi.fn(),
  assignRecordsToSprint: vi.fn(),
  removeRecordsFromSprint: vi.fn(),
  closeBoardSprint: vi.fn(),
  readSprintFacts: vi.fn(),
  assertMayDrop: vi.fn(),
  readScopeOf: vi.fn(),
  recordReadScopeSql: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../metamodel.js')>();
  return { ...actual, accountId: mocks.accountId, listObjectTypes: vi.fn() };
});
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../records.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../records.js')>();
  return {
    ...actual,
    getRecord: mocks.getRecord,
    isRecordAuditor: mocks.isRecordAuditor,
    assertMayChangeTask: mocks.assertMayChangeTask,
    recordReadScopeSql: mocks.recordReadScopeSql,
  };
});
vi.mock('../dev/project-access.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/project-access.js')>();
  return { ...actual, readScopeOf: mocks.readScopeOf };
});
vi.mock('../helpdesk/rights.js', () => ({ assertMayHandleTicket: mocks.assertMayHandleTicket }));
vi.mock('../assignee-validation.js', () => ({ assertAssignableUsers: mocks.assertAssignableUsers }));
vi.mock('../records-open-children.js', () => ({ setStatusClosingChildren: mocks.setStatusClosingChildren }));
vi.mock('./link-tools.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./link-tools.js')>();
  return { ...actual, assertLinkEndpointEditable: mocks.assertLinkEndpointEditable };
});
vi.mock('../dev/boards.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/boards.js')>();
  return {
    ...actual,
    assertBoardAccess: mocks.assertBoardAccess,
    assertBoardManage: mocks.assertBoardManage,
    assertColumnAccess: mocks.assertColumnAccess,
    moveRecord: mocks.moveRecord,
    setEstimate: mocks.setEstimate,
  };
});
vi.mock('../dev/backlog.js', () => ({
  readBacklog: mocks.readBacklog,
  readBacklogArchive: mocks.readBacklogArchive,
}));
vi.mock('../dev/backlog-actions.js', () => ({ reorderBacklog: mocks.reorderBacklog }));
vi.mock('../dev/board-sprints.js', () => ({
  listBoardSprints: mocks.listBoardSprints,
  createBoardSprint: mocks.createBoardSprint,
  updateBoardSprint: mocks.updateBoardSprint,
  startBoardSprint: mocks.startBoardSprint,
  assignRecordsToSprint: mocks.assignRecordsToSprint,
  removeRecordsFromSprint: mocks.removeRecordsFromSprint,
  closeBoardSprint: mocks.closeBoardSprint,
}));
vi.mock('../dev/sprint-facts.js', () => ({ readSprintFacts: mocks.readSprintFacts }));
vi.mock('../dev/sprint-close.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/sprint-close.js')>();
  return { ...actual, assertMayDrop: mocks.assertMayDrop };
});

import { findTool, InvalidToolArgs, type McpTool } from './tools.js';

const VIEWER: Viewer = { userId: 77, role: 'admin', isStaff: true };

function tool(name: string): McpTool {
  const found = findTool(name);
  if (!found) throw new Error(`Инструмент ${name} не зарегистрирован`);
  return found;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountId.mockResolvedValue(1);
  mocks.can.mockResolvedValue(true);
  mocks.isRecordAuditor.mockResolvedValue(false);
  mocks.assertMayChangeTask.mockResolvedValue(undefined);
  mocks.assertMayHandleTicket.mockResolvedValue(undefined);
  mocks.assertAssignableUsers.mockResolvedValue(undefined);
  mocks.assertBoardManage.mockResolvedValue(undefined);
  mocks.assertMayDrop.mockResolvedValue(undefined);
  mocks.readScopeOf.mockResolvedValue({ allowedProjectIds: null });
  mocks.recordReadScopeSql.mockReturnValue('');
});

describe('MCP бэклог и спринты (#452)', () => {
  it('get_backlog возвращает бэклог и опционально архив', async () => {
    mocks.readBacklog.mockResolvedValue({ projectId: 5, items: [{ id: 10 }], sprints: [] });
    mocks.readBacklogArchive.mockResolvedValue({ items: [{ id: 11 }] });

    expect(await tool('get_backlog').handler({ projectId: 5 }, VIEWER)).toEqual({
      projectId: 5,
      items: [{ id: 10 }],
      sprints: [],
    });
    expect(mocks.readBacklogArchive).not.toHaveBeenCalled();

    expect(await tool('get_backlog').handler({ projectId: 5, includeArchive: true }, VIEWER)).toEqual({
      projectId: 5,
      items: [{ id: 10 }],
      sprints: [],
      archived: [{ id: 11 }],
    });
  });

  it('list_sprints по умолчанию включает факты скорости и переносов', async () => {
    mocks.listBoardSprints.mockResolvedValue([{ id: 2, name: 'Спринт 1', state: 'active', recordIds: [10] }]);
    mocks.readSprintFacts.mockResolvedValue({ velocity: 18, carryovers: 2 });

    expect(await tool('list_sprints').handler({ boardId: 3 }, VIEWER)).toEqual({
      boardId: 3,
      sprints: [{ id: 2, name: 'Спринт 1', state: 'active', recordIds: [10] }],
      facts: { velocity: 18, carryovers: 2 },
    });

    mocks.readSprintFacts.mockClear();
    expect(await tool('list_sprints').handler({ boardId: 3, includeFacts: false }, VIEWER)).toEqual({
      boardId: 3,
      sprints: [{ id: 2, name: 'Спринт 1', state: 'active', recordIds: [10] }],
    });
    expect(mocks.readSprintFacts).not.toHaveBeenCalled();
  });

  it('set_estimate проверяет права, валидирует диапазон и снимает оценку через null', async () => {
    mocks.getRecord.mockResolvedValue({ id: 10, title: 'Задача', objectTypeKey: 'task', data: { estimate: 3 } });
    mocks.setEstimate.mockResolvedValue(true);

    expect(await tool('set_estimate').handler({ recordId: 10, points: 5 }, VIEWER)).toEqual({
      ok: true, recordId: 10, points: 5,
    });
    expect(await tool('set_estimate').handler({ recordId: 10, points: null }, VIEWER)).toEqual({
      ok: true, recordId: 10, points: null,
    });
    await expect(tool('set_estimate').handler({ recordId: 10, points: 1000 }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
    await expect(tool('set_estimate').handler({ recordId: 10 }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);

    mocks.can.mockResolvedValueOnce(false);
    await expect(tool('set_estimate').handler({ recordId: 10, points: 2 }, VIEWER))
      .rejects.toMatchObject({ status: 403 });
  });

  it('bulk_set_estimate по умолчанию работает в dry_run=true и применяет только с dry_run=false', async () => {
    mocks.getRecord
      .mockResolvedValueOnce({ id: 10, title: 'А', objectTypeKey: 'task', data: { estimate: 2 } })
      .mockResolvedValueOnce({ id: 11, title: 'Б', objectTypeKey: 'task', data: {} });

    const preview = await tool('bulk_set_estimate').handler({ recordIds: [10, 11], points: 5 }, VIEWER);
    expect(preview).toMatchObject({
      dryRun: true,
      count: 2,
      points: 5,
      items: [
        { recordId: 10, title: 'А', currentEstimate: 2, nextEstimate: 5 },
        { recordId: 11, title: 'Б', currentEstimate: null, nextEstimate: 5 },
      ],
    });
    expect(mocks.setEstimate).not.toHaveBeenCalled();

    mocks.getRecord
      .mockResolvedValueOnce({ id: 10, title: 'А', objectTypeKey: 'task', data: { estimate: 2 } })
      .mockResolvedValueOnce({ id: 11, title: 'Б', objectTypeKey: 'task', data: {} })
      .mockResolvedValueOnce({ id: 12, title: 'В', objectTypeKey: 'task', data: {} });
    mocks.setEstimate
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('raw pg constraint records_fkey'));

    const applied = await tool('bulk_set_estimate').handler({ recordIds: [10, 11, 12], points: 5, dry_run: false }, VIEWER);
    expect(applied).toEqual({
      dryRun: false,
      ok: false,
      points: 5,
      updated: [10],
      failed: [
        { recordId: 11, error: 'Задача не найдена' },
        { recordId: 12, error: 'Ошибка сохранения оценки' },
      ],
    });
  });

  it('reorder_backlog требует хотя бы одного соседа и передаёт порядок в домен', async () => {
    await expect(tool('reorder_backlog').handler({ recordId: 10 }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);

    mocks.reorderBacklog.mockResolvedValue(undefined);
    expect(await tool('reorder_backlog').handler({ recordId: 10, afterId: 9 }, VIEWER)).toEqual({
      ok: true, recordId: 10, afterId: 9, beforeId: null,
    });
    expect(mocks.reorderBacklog).toHaveBeenCalledWith(10, { afterId: 9, beforeId: null }, VIEWER);
  });

  it('create_sprint, update_sprint и start_sprint валидируют даты и делегируют домену', async () => {
    await expect(tool('create_sprint').handler({ boardId: 1, name: 'S1', startsOn: '15.12.2026' }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
    await expect(tool('create_sprint').handler({
      boardId: 1, name: 'S1', recordIds: Array.from({ length: 101 }, (_, i) => i + 1),
    }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);

    mocks.createBoardSprint.mockResolvedValue({ id: 30, name: 'S1', state: 'planned' });
    expect(await tool('create_sprint').handler({
      boardId: 1, name: 'S1', goal: 'Закрыть долг', startsOn: '2026-12-15', endsOn: '2026-12-29', capacity: 25,
    }, VIEWER)).toEqual({ id: 30, name: 'S1', state: 'planned' });

    mocks.updateBoardSprint.mockResolvedValue({ id: 30, name: 'S1-upd', capacity: 30 });
    expect(await tool('update_sprint').handler({ boardId: 1, sprintId: 30, name: 'S1-upd', capacity: 30 }, VIEWER))
      .toEqual({ id: 30, name: 'S1-upd', capacity: 30 });

    mocks.startBoardSprint.mockResolvedValue({ id: 30, state: 'active' });
    expect(await tool('start_sprint').handler({ boardId: 1, sprintId: 30 }, VIEWER))
      .toEqual({ id: 30, state: 'active' });
  });

  it('sprint_assign и sprint_remove поддерживают dry_run=true без изменений', async () => {
    mocks.listBoardSprints.mockResolvedValue([{ id: 30, name: 'S1', state: 'active', recordIds: [10] }]);
    mocks.getRecord.mockResolvedValue({ id: 12, title: 'Срочно' });

    const assignPreview = await tool('sprint_assign').handler({
      boardId: 1, sprintId: 30, recordIds: [12], dry_run: true,
    }, VIEWER);
    expect(assignPreview).toMatchObject({
      dryRun: true,
      willMarkLate: true,
      records: [{ recordId: 12, title: 'Срочно', alreadyInSprint: false }],
    });
    expect(mocks.assignRecordsToSprint).not.toHaveBeenCalled();

    mocks.assignRecordsToSprint.mockResolvedValue({ added: [12] });
    expect(await tool('sprint_assign').handler({ boardId: 1, sprintId: 30, recordIds: [12] }, VIEWER))
      .toEqual({ added: [12] });

    const removePreview = await tool('sprint_remove').handler({
      boardId: 1, sprintId: 30, recordIds: [10], dry_run: true,
    }, VIEWER);
    expect(removePreview).toMatchObject({ dryRun: true, inSprintCount: 1 });
    expect(mocks.removeRecordsFromSprint).not.toHaveBeenCalled();

    mocks.removeRecordsFromSprint.mockResolvedValue({ removed: [10] });
    expect(await tool('sprint_remove').handler({ boardId: 1, sprintId: 30, recordIds: [10] }, VIEWER))
      .toEqual({ removed: [10] });

    // Закрытый спринт отклоняется даже в dry_run=true.
    mocks.listBoardSprints.mockResolvedValueOnce([{ id: 31, name: 'Closed', state: 'closed', recordIds: [10] }]);
    await expect(tool('sprint_assign').handler({ boardId: 1, sprintId: 31, recordIds: [12], dry_run: true }, VIEWER))
      .rejects.toMatchObject({ status: 400, code: 'sprint_already_closed' });
  });

  it('close_sprint по умолчанию делает dry_run=true с расчётом решений, скрывает невидимые задачи и валидирует границы', async () => {
    await expect(tool('close_sprint').handler({
      boardId: 1, sprintId: 30, decisions: [{ recordId: 12, to: 'drop' }],
    }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
    await expect(tool('close_sprint').handler({
      boardId: 1, sprintId: 30, decisions: [{ recordId: 12, to: 'backlog', note: 'x'.repeat(501) }],
    }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);

    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 1, kind: 'continuous', closedAt: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 30, name: 'Спринт 1', state: 'active' }] })
      .mockResolvedValueOnce({
        rows: [
          { id: 10, title: 'Готовая', statusKey: 'done', statusActive: false, columnStage: 'done', visible: true },
          { id: 12, title: 'Хвост', statusKey: 'in_progress', statusActive: true, columnStage: 'progress', visible: true },
          { id: 13, title: 'Секретный хвост', statusKey: 'in_progress', statusActive: true, columnStage: 'progress', visible: false },
        ],
      });

    const preview = await tool('close_sprint').handler({
      boardId: 1,
      sprintId: 30,
      carryTo: 'backlog',
      decisions: [{ recordId: 12, to: 'drop', reason: 'outdated', note: 'Неактуально' }],
    }, VIEWER);

    expect(preview).toMatchObject({
      dryRun: true,
      sprintId: 30,
      totalTasks: 3,
      completedCount: 1,
      incompleteCount: 2,
      decisions: [{ recordId: 12, to: 'drop', reason: 'outdated', note: 'Неактуально', title: 'Хвост' }],
      hiddenIncompleteCount: 1,
    });
    expect(JSON.stringify(preview)).not.toContain('Секретный хвост');
    expect(mocks.closeBoardSprint).not.toHaveBeenCalled();

    // Закрытая доска отклоняется и в dry_run=true.
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 1, kind: 'continuous', closedAt: '2026-12-01T00:00:00Z' }] });
    await expect(tool('close_sprint').handler({ boardId: 1, sprintId: 30 }, VIEWER))
      .rejects.toMatchObject({ status: 400, code: 'board_closed' });

    mocks.closeBoardSprint.mockResolvedValue({ closed: true, sprintId: 30 });
    const closed = await tool('close_sprint').handler({
      boardId: 1,
      sprintId: 30,
      carryTo: 'backlog',
      dry_run: false,
      goalAchieved: true,
    }, VIEWER);
    expect(closed).toEqual({ closed: true, sprintId: 30 });
    expect(mocks.closeBoardSprint).toHaveBeenCalledWith(
      1,
      30,
      VIEWER.userId,
      expect.objectContaining({ carryTo: 'backlog', goalAchieved: true }),
      VIEWER,
    );
  });
});

describe('dry_run на set_status и triage_record (#457)', () => {
  it('set_status с dry_run=true проверяет целевой статус и скрывает недоступные подзадачи', async () => {
    mocks.getRecord.mockResolvedValue({ id: 40, objectTypeKey: 'task', statusKey: 'in_progress' });
    mocks.query
      .mockResolvedValueOnce({ rows: [{ key: 'done', name: 'Выполнена', active: false }] })
      .mockResolvedValueOnce({
        rows: [
          { id: 41, title: 'Открытая подзадача', visible: true },
          { id: 42, title: 'Скрытая подзадача', visible: false },
        ],
      });

    const preview = await tool('set_status').handler({ recordId: 40, statusKey: 'done', dry_run: true }, VIEWER);
    expect(preview).toMatchObject({
      dryRun: true,
      recordId: 40,
      currentStatus: 'in_progress',
      targetStatus: 'done',
      closesRecord: true,
      openChildren: [{ id: 41, title: 'Открытая подзадача' }],
      hiddenOpenChildrenCount: 1,
    });
    expect(JSON.stringify(preview)).not.toContain('Скрытая подзадача');
    expect(mocks.setStatusClosingChildren).not.toHaveBeenCalled();
  });

  it('triage_record с dry_run=true проверяет доступ и возвращает план без изменений', async () => {
    mocks.getRecord.mockResolvedValue({ id: 50, objectTypeKey: 'task', statusKey: 'new' });
    mocks.assertColumnAccess.mockResolvedValue(3);

    const preview = await tool('triage_record').handler({
      recordId: 50,
      action: 'accept',
      reason: 'Приоритет P1 на доску',
      priority: 'P1',
      module: 'api',
      assigneeId: 77,
      columnId: 9,
      dry_run: true,
    }, VIEWER);
    expect(preview).toMatchObject({
      dryRun: true,
      recordId: 50,
      action: 'accept',
      priority: 1,
      severity: 'P1',
      module: 'api',
      assigneeId: 77,
      columnId: 9,
    });
    expect(mocks.moveRecord).not.toHaveBeenCalled();
  });
});
