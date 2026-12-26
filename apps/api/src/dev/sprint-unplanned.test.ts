// Задачи «вне плана» в активном спринте: кто решил, причина и что вытеснила (GitLab #406).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const clientQuery = vi.fn();
  const poolQuery = vi.fn();
  const tx = vi.fn(async <T>(fn: (c: { query: typeof clientQuery }) => Promise<T>) => fn({ query: clientQuery }));
  const assertBoardAccess = vi.fn(async () => undefined);
  const assertBoardManage = vi.fn(async () => undefined);
  const assertMayChangeTask = vi.fn(async () => undefined);
  const readScopeOf = vi.fn(async () => ({ hiddenIds: [], memberProjectIds: [] }));
  const projectKeysOfRecords = vi.fn(async (_ids?: readonly number[], _acc?: number, _db?: unknown) => new Map<number, string>());
  return {
    clientQuery,
    poolQuery,
    tx,
    assertBoardAccess,
    assertBoardManage,
    assertMayChangeTask,
    readScopeOf,
    projectKeysOfRecords,
  };
});

vi.mock('../db.js', () => ({ pool: { query: mocks.poolQuery }, tx: mocks.tx }));
vi.mock('../metamodel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../metamodel.js')>()),
  accountId: vi.fn(async () => 1),
}));
vi.mock('../permissions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../permissions.js')>()),
  visibleDataSql: (_r: unknown, _t: unknown, _k: unknown, expr: string) => expr,
}));
vi.mock('../records.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../records.js')>()),
  assertMayChangeTask: mocks.assertMayChangeTask,
  recordReadScopeSql: () => '',
}));
vi.mock('./boards.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./boards.js')>()),
  assertBoardAccess: mocks.assertBoardAccess,
  assertBoardManage: mocks.assertBoardManage,
}));
vi.mock('./project-access.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./project-access.js')>()),
  readScopeOf: mocks.readScopeOf,
}));
vi.mock('./project-key.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./project-key.js')>()),
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: Map<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));

const { assignRecordsToSprint, listBoardSprints, normalizeUnplannedOptions } = await import('./board-sprints.js');

const VIEWER = { userId: 7, role: 'member' as const, isStaff: true };

describe('задача «вне плана» в активном спринте (#406)', () => {
  beforeEach(() => {
    mocks.clientQuery.mockReset();
    mocks.poolQuery.mockReset();
    mocks.tx.mockClear();
    mocks.assertMayChangeTask.mockReset().mockResolvedValue(undefined);
    mocks.projectKeysOfRecords.mockReset().mockResolvedValue(new Map());
  });

  it('normalizeUnplannedOptions проверяет пересечение, длину причины и состояние спринта', () => {
    expect(normalizeUnplannedOptions([10], { decidedBy: 5, reason: '  Срочно  ', displacedRecordIds: [20, 20] }, 'active'))
      .toEqual({ decidedBy: 5, reason: 'Срочно', displacedIds: [20] });

    expect(() => normalizeUnplannedOptions([10], { displacedRecordIds: [10] }, 'active'))
      .toThrow(/одновременно добавить и вытеснить/i);

    expect(() => normalizeUnplannedOptions([10], { displacedRecordIds: [20] }, 'planned'))
      .toThrow(/только в активном спринте/i);

    expect(() => normalizeUnplannedOptions([10], { reason: 'а'.repeat(501) }, 'active'))
      .toThrow(/500/);
  });

  it('assignRecordsToSprint в активном спринте блокирует records до спринта, фиксирует decidedBy, причину и вытеснение', async () => {
    // 1. loadBoardHead
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: 42, kind: 'standard', closedAt: null }] });
    // 2. tx queries:
    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [{ id: 101 }, { id: 205 }] }) // single sorted FOR UPDATE on records BEFORE sprint
      .mockResolvedValueOnce({ rows: [{ id: 21, name: 'Спринт 24', state: 'active' }] }) // FOR UPDATE sprint
      .mockResolvedValueOnce({ rows: [{ id: 9, name: 'Анна Ким' }] }) // decider user
      .mockResolvedValueOnce({ rows: [{ id: 101 }] }) // displaced check in sprint
      .mockResolvedValueOnce({ rows: [{ id: 205 }] }) // target task exists
      .mockResolvedValueOnce({ rows: [{ recordId: 205 }] }) // already placed on board
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // remove from other open sprint
      .mockResolvedValueOnce({ rows: [{ recordId: 205 }] }) // INSERT dev_sprint_records RETURNING
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // DELETE displaced from sprint
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // record_actions added
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // record_actions displaced

    // 3. getSprintOrThrow (fetchBoardSprintsFromDb)
    const nowIso = '2026-12-14T10:00:00.000Z';
    mocks.poolQuery
      .mockResolvedValueOnce({
        rows: [{
          id: 21, boardId: 42, name: 'Спринт 24', goal: 'Цель', startsOn: '2026-12-07', endsOn: '2026-12-18',
          capacity: 20, state: 'active', startedAt: '2026-12-07T09:00:00.000Z', closedAt: null,
          goalAchieved: null, retrospective: '', summary: {}, createdBy: 1, createdAt: nowIso, updatedAt: nowIso,
        }],
      })
      .mockResolvedValueOnce({
        rows: [{
          sprintId: 21, recordId: 205, statusKey: 'in_progress', statusActive: true, columnStage: 'active',
          estimate: 3, canReadEstimate: true, late: true, addedAt: nowIso,
          decidedById: 9, decidedByName: 'Анна Ким', unplannedReason: 'Срочный баг у клиента',
          displacedRecordIds: [101],
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: 101, title: 'Старый рефакторинг' }] });

    const sprint = await assignRecordsToSprint(
      42, 21, VIEWER.userId, [205], VIEWER,
      { decidedBy: 9, reason: 'Срочный баг у клиента', displacedRecordIds: [101] },
    );

    // Проверяем права на обе задачи — добавляемую и вытесняемую (до транзакции)
    expect(mocks.assertMayChangeTask).toHaveBeenCalledWith(101, VIEWER.userId);
    expect(mocks.assertMayChangeTask).toHaveBeenCalledWith(205, VIEWER.userId);

    // Порядок блокировок: сначала все records в возрастающем порядке id, затем dev_board_sprints
    expect(mocks.clientQuery.mock.calls[0]![0]).toContain('FROM records');
    expect(mocks.clientQuery.mock.calls[0]![1]).toEqual([1, [101, 205]]);
    expect(mocks.clientQuery.mock.calls[1]![0]).toContain('FROM dev_board_sprints');
    // Проверка активного сотрудника без групп и заблокированных
    expect(mocks.clientQuery.mock.calls[2]![0]).toContain("u.status = 'active'");
    expect(mocks.clientQuery.mock.calls[2]![0]).toContain("u.type = 'user'");

    // Вставка записала decided_by, unplanned_reason, displaced_record_ids
    expect(mocks.clientQuery.mock.calls[7]![1]).toEqual([1, 21, [205], 7, 9, 'Срочный баг у клиента', [101]]);
    // Вытесненная задача снята со спринта
    expect(mocks.clientQuery.mock.calls[8]![0]).toContain('DELETE FROM dev_sprint_records');
    expect(mocks.clientQuery.mock.calls[8]![1]).toEqual([1, 21, [101]]);
    // projectKeysOfRecords вызван на клиенте транзакции c (видит незафиксированный record_locations)
    expect(mocks.projectKeysOfRecords.mock.calls[0]![2]).toBeDefined();
    // След в record_actions записан в обе карточки
    expect(mocks.clientQuery.mock.calls[9]![1][2]).toContain('решил Анна Ким');
    expect(mocks.clientQuery.mock.calls[9]![1][2]).toContain('вытеснила AVA-101');
    expect(mocks.clientQuery.mock.calls[10]![1][2]).toContain('вытеснена из спринта «Спринт 24»');
    expect(mocks.clientQuery.mock.calls[10]![1][2]).toContain('AVA-205');

    // Ответ listBoardSprints содержит lateDetails с ключом и названием вытесненной задачи
    expect(sprint.lateRecordIds).toEqual([205]);
    expect(sprint.lateDetails).toEqual([{
      recordId: 205,
      addedAt: nowIso,
      decidedById: 9,
      decidedByName: 'Анна Ким',
      reason: 'Срочный баг у клиента',
      displaced: [{ id: 101, key: 'AVA-101', title: 'Старый рефакторинг' }],
    }]);
  });

  it('listBoardSprints не раскрывает скрытые вытесненные задачи, если они отфильтрованы правами видимости', async () => {
    const nowIso = '2026-12-14T10:00:00.000Z';
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 42, kind: 'standard', closedAt: null }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 21, boardId: 42, name: 'Спринт 24', goal: '', startsOn: null, endsOn: null,
          capacity: null, state: 'active', startedAt: '2026-12-07T09:00:00.000Z', closedAt: null,
          goalAchieved: null, retrospective: '', summary: {}, createdBy: 1, createdAt: nowIso, updatedAt: nowIso,
        }],
      })
      .mockResolvedValueOnce({
        rows: [{
          sprintId: 21, recordId: 205, statusKey: 'in_progress', statusActive: true, columnStage: 'active',
          estimate: null, canReadEstimate: true, late: true, addedAt: nowIso,
          decidedById: 7, decidedByName: 'Виктор', unplannedReason: null,
          displacedRecordIds: [999],
        }],
      })
      .mockResolvedValueOnce({ rows: [] }); // 999 скрыта или удалена

    const [sprint] = await listBoardSprints(42, VIEWER);
    expect(sprint!.lateDetails![0]!.displaced).toEqual([]);
  });
});
