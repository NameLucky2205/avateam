// Модульные тесты closeReleaseBoard / previewReleaseClose (#491, #660) без зависимости от PostgreSQL:
// проверяют усечение предпросмотра >200, defaultDecision + RBAC, forceLeaveOpen и targetBoardId шага 2.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  runWithActorPermissions: vi.fn(),
  can: vi.fn(),
  visibleDataSql: vi.fn(),
  isRecordAuditor: vi.fn(),
  recordReadScopeSql: vi.fn(),
  notHiddenSql: vi.fn(),
  projectVisibilitySql: vi.fn(),
  readScopeForRecords: vi.fn(),
  readScopeOf: vi.fn(),
  assertBoardAccess: vi.fn(),
  assertBoardManage: vi.fn(),
  assertSafeProjectDetach: vi.fn(),
  canChangeCardSql: vi.fn(),
  assertMayDropReleaseTasks: vi.fn(),
  attachSubtaskToNextRelease: vi.fn(),
  carryTargets: vi.fn(),
  detachBoardCardToBacklog: vi.fn(),
  dropTaskFromRelease: vi.fn(),
  lockReleaseTasks: vi.fn(),
  markCarried: vi.fn(),
  moveLinkedTasksOnReleaseClose: vi.fn(),
  compositionOf: vi.fn(),
  readReleases: vi.fn(),
  releaseHeads: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  visibleProjectTitles: vi.fn(),
  assertMayRunRelease: vi.fn(),
  assertReleaseStarted: vi.fn(),
  boardManageRefusal: vi.fn(),
  releaseRowOf: vi.fn(),
  notifyProductSubscribers: vi.fn(),
  onReleaseClosedGeneratePublication: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: async <T>(fn: (c: { query: typeof mocks.txQuery }) => Promise<T>): Promise<T> =>
    fn({ query: mocks.txQuery }),
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId, accountTimezone: vi.fn() }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: mocks.runWithActorPermissions,
}));
vi.mock('../permissions.js', () => ({
  can: mocks.can,
  visibleDataSql: mocks.visibleDataSql,
}));
vi.mock('../records.js', () => ({
  isRecordAuditor: mocks.isRecordAuditor,
  recordReadScopeSql: mocks.recordReadScopeSql,
}));
vi.mock('./project-access.js', () => ({
  notHiddenSql: mocks.notHiddenSql,
  projectVisibilitySql: mocks.projectVisibilitySql,
  readScopeForRecords: mocks.readScopeForRecords,
  readScopeOf: mocks.readScopeOf,
}));
vi.mock('./boards.js', () => ({
  assertBoardAccess: mocks.assertBoardAccess,
  assertBoardManage: mocks.assertBoardManage,
  assertSafeProjectDetach: mocks.assertSafeProjectDetach,
  canChangeCardSql: mocks.canChangeCardSql,
}));
vi.mock('./product-release-actions.js', () => ({
  MAX_RELEASE_REASON: 500,
  validateReleaseDecisions: (input: readonly Record<string, unknown>[] | undefined) => {
    const byId = new Map<number, Record<string, unknown>>();
    for (const d of input ?? []) {
      byId.set(Number(d.recordId), d);
    }
    return byId;
  },
  assertMayDropReleaseTasks: mocks.assertMayDropReleaseTasks,
  attachSubtaskToNextRelease: mocks.attachSubtaskToNextRelease,
  carryTargets: mocks.carryTargets,
  detachBoardCardToBacklog: mocks.detachBoardCardToBacklog,
  dropTaskFromRelease: mocks.dropTaskFromRelease,
  lockReleaseTasks: mocks.lockReleaseTasks,
  markCarried: mocks.markCarried,
  moveLinkedTasksOnReleaseClose: mocks.moveLinkedTasksOnReleaseClose,
}));
vi.mock('./product-releases.js', () => ({
  compositionOf: mocks.compositionOf,
  readReleases: mocks.readReleases,
  releaseHeads: mocks.releaseHeads,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: () => (id: number) => `AVA-${id}`,
}));
vi.mock('./visible-projects.js', () => ({
  visibleProjectTitles: mocks.visibleProjectTitles,
}));
vi.mock('./release-passport.js', () => ({
  assertMayRunRelease: mocks.assertMayRunRelease,
  assertReleaseStarted: mocks.assertReleaseStarted,
  boardManageRefusal: mocks.boardManageRefusal,
  releaseRowOf: mocks.releaseRowOf,
}));
vi.mock('./product-versions-actions.js', () => ({
  notifyProductSubscribers: mocks.notifyProductSubscribers,
}));
vi.mock('./release-publications.js', () => ({
  onReleaseClosedGeneratePublication: mocks.onReleaseClosedGeneratePublication,
}));

import { closeReleaseBoard, previewReleaseClose, validateDefaultReleaseDecision } from './release-close.js';

const adminViewer = { userId: 7, role: 'admin' as const, isStaff: true };
const memberViewer = { userId: 8, role: 'member' as const, isStaff: true };

const REL_SRC = {
  id: 100,
  boardId: 10,
  name: 'Релиз 1.0',
  version: '1.0',
  endsOn: '2026-12-30',
  closedAt: null,
  productId: 50,
  productName: 'Продукт',
};
const REL_DST = {
  id: 101,
  boardId: 11,
  name: 'Релиз 1.1',
  version: '1.1',
  endsOn: '2027-01-30',
  closedAt: null,
  productId: 50,
  productName: 'Продукт',
};
const REL_ALT = {
  id: 102,
  boardId: 12,
  name: 'Релиз 1.2',
  version: '1.2',
  endsOn: '2027-02-28',
  closedAt: null,
  productId: 50,
  productName: 'Продукт',
};

const BOARD_RESULT_ROW = {
  boardId: '10',
  closedAt: '2026-12-30T12:00:00.000Z',
  plannedPoints: 0,
  donePoints: 0,
  plannedCards: 1,
  doneCards: 0,
  carriedCards: 0,
  goalAchieved: null,
};

function setupBoardQueries(opts: {
  boards?: Record<number, { id: number; name: string; kind: 'milestones' | 'standard'; projectId: number | null; closedAt: string | null }>;
  releaseByBoard?: Record<number, number>;
  openCards?: Array<{ id: number; title: string; canChange?: boolean }>;
  linkedIds?: number[];
  compRows?: Array<{
    id: number;
    title: string;
    parentId?: number | null;
    isOpen?: boolean;
    onReleaseBoard?: boolean;
    isVisible?: boolean;
    canChange?: boolean;
  }>;
  capturedActions?: Array<{ sql: string; params: unknown[] }>;
  capturedTxQueries?: Array<{ sql: string; params: unknown[] }>;
  capturedSnapshot?: { value: unknown };
}) {
  const boardsMap = opts.boards ?? {
    10: { id: 10, name: 'Релиз 1.0', kind: 'milestones', projectId: 50, closedAt: null },
    11: { id: 11, name: 'Релиз 1.1', kind: 'milestones', projectId: 50, closedAt: null },
    12: { id: 12, name: 'Релиз 1.2', kind: 'milestones', projectId: 50, closedAt: null },
  };
  const relByBoard = opts.releaseByBoard ?? { 10: 100, 11: 101, 12: 102 };
  const openCards = (opts.openCards ?? []).map((c) => ({
    id: String(c.id),
    title: c.title,
    statusName: 'В работе',
    columnId: '1001',
    statusKey: 'in_progress',
    statusActive: true,
    estimate: null,
    projectId: '50',
    assigneeName: null,
    openChildren: 0,
    canChange: c.canChange ?? true,
  }));
  const linkedIds = opts.linkedIds ?? [];
  const compRows = (opts.compRows ?? []).map((r) => ({
    id: String(r.id),
    title: r.title,
    parentId: r.parentId == null ? null : String(r.parentId),
    isOpen: r.isOpen ?? true,
    isCancelled: false,
    isDuplicate: false,
    isDeleted: false,
    onReleaseBoard: r.onReleaseBoard ?? false,
    isVisible: r.isVisible ?? true,
    canChange: r.canChange ?? true,
  }));

  const handleQuery = async (sql: string, params: unknown[] = [], isTx = false) => {
    if (isTx) opts.capturedTxQueries?.push({ sql, params });
    if (sql.includes('FROM boards') && sql.includes('id = ANY($1::bigint[])')) {
      const ids = params[0] as number[];
      return {
        rows: ids
          .map((id) => boardsMap[id])
          .filter(Boolean)
          .map((b) => ({ id: String(b!.id), closedAt: b!.closedAt })),
      };
    }
    if (sql.includes('FROM boards') && sql.includes('WHERE id = $1')) {
      const id = Number(params[0]);
      const b = boardsMap[id];
      return { rows: b ? [b] : [] };
    }
    if (sql.includes('FROM boards b') && sql.includes('LIMIT 100')) {
      return { rows: [] };
    }
    if (sql.includes('FROM board_columns') && sql.includes("stage = 'done'")) {
      return { rows: [{ id: '1099' }] };
    }
    if (sql.includes('FROM board_columns')) {
      return { rows: [{ id: '2001' }] };
    }
    if (sql.includes('FROM dev_releases WHERE account_id = $1 AND board_id = $2')) {
      const bid = Number(params[1]);
      return { rows: relByBoard[bid] != null ? [{ id: String(relByBoard[bid]) }] : [] };
    }
    if (sql.includes('FROM record_locations l') && sql.includes('JOIN records r')) {
      return { rows: openCards };
    }
    if (sql.includes('FROM dev_release_tasks WHERE account_id = $1 AND release_id = $2')) {
      return { rows: linkedIds.map((id) => ({ record_id: String(id) })) };
    }
    if (sql.includes('AS "onReleaseBoard"')) {
      return { rows: compRows };
    }
    if (sql.includes('SELECT id, data FROM records WHERE id = $1')) {
      return { rows: [{ id: String(params[0]), data: {} }] };
    }
    if (sql.includes('DELETE FROM record_locations WHERE record_id = $1')) {
      return { rows: [{ isPrimary: true }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO record_actions')) {
      opts.capturedActions?.push({ sql, params });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO board_results')) {
      return { rows: [BOARD_RESULT_ROW] };
    }
    if (sql.includes('UPDATE dev_releases SET released_at')) {
      if (opts.capturedSnapshot) opts.capturedSnapshot.value = JSON.parse(String(params[1]));
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('UPDATE boards SET closed_at') || sql.includes('FOR UPDATE')) {
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };

  mocks.poolQuery.mockImplementation((sql: string, params?: unknown[]) => handleQuery(sql, params, false));
  mocks.txQuery.mockImplementation((sql: string, params?: unknown[]) => handleQuery(sql, params, true));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.accountId.mockResolvedValue(1);
  mocks.runWithActorPermissions.mockImplementation(async (_userId: number, fn: () => unknown) => fn());
  mocks.can.mockResolvedValue(true);
  mocks.visibleDataSql.mockReturnValue('NULL');
  mocks.isRecordAuditor.mockResolvedValue(false);
  mocks.recordReadScopeSql.mockReturnValue('');
  mocks.notHiddenSql.mockReturnValue('TRUE');
  mocks.projectVisibilitySql.mockReturnValue('TRUE');
  mocks.readScopeForRecords.mockResolvedValue({});
  mocks.readScopeOf.mockResolvedValue({});
  mocks.assertBoardAccess.mockResolvedValue(undefined);
  mocks.assertBoardManage.mockResolvedValue({ projectId: null });
  mocks.assertSafeProjectDetach.mockResolvedValue(undefined);
  mocks.canChangeCardSql.mockReturnValue('TRUE');
  mocks.assertMayDropReleaseTasks.mockResolvedValue(undefined);
  mocks.attachSubtaskToNextRelease.mockResolvedValue(undefined);
  mocks.carryTargets.mockResolvedValue([REL_DST, REL_ALT]);
  mocks.detachBoardCardToBacklog.mockResolvedValue(undefined);
  mocks.dropTaskFromRelease.mockResolvedValue(undefined);
  mocks.lockReleaseTasks.mockResolvedValue(undefined);
  mocks.markCarried.mockResolvedValue(undefined);
  mocks.moveLinkedTasksOnReleaseClose.mockResolvedValue([]);
  mocks.compositionOf.mockResolvedValue([]);
  mocks.readReleases.mockResolvedValue([]);
  mocks.releaseHeads.mockResolvedValue([REL_SRC]);
  mocks.projectKeysOfRecords.mockResolvedValue(new Map());
  mocks.visibleProjectTitles.mockResolvedValue(new Map());
  mocks.assertMayRunRelease.mockReturnValue(undefined);
  mocks.assertReleaseStarted.mockReturnValue(undefined);
  mocks.boardManageRefusal.mockResolvedValue(null);
  mocks.releaseRowOf.mockResolvedValue({ ownerId: 7, ownerActive: true, startedAt: '2026-12-01T00:00:00Z' });
  mocks.notifyProductSubscribers.mockResolvedValue(undefined);
  mocks.onReleaseClosedGeneratePublication.mockResolvedValue(undefined);
});

describe('previewReleaseClose (#660)', () => {
  it('возвращает openTasksTruncated=true и полное число openCount / openVisible при >200 открытых задач', async () => {
    const cards205 = Array.from({ length: 205 }, (_, i) => ({ id: 1000 + i, title: `Card ${i + 1}` }));
    const comp205 = Array.from({ length: 205 }, (_, i) => ({ releaseId: 100, recordId: 2000 + i }));
    const releaseRows201 = Array.from({ length: 201 }, (_, i) => ({
      id: String(2000 + i),
      title: `Task ${i + 1}`,
      statusKey: 'in_progress',
      statusName: 'В работе',
      projectId: '50',
      assigneeName: null,
      viaBoard: false,
      openChildren: 0,
      canChange: true,
    }));

    mocks.readReleases.mockResolvedValue([{ ...REL_SRC, total: 210, closed: 5 }]);
    mocks.compositionOf.mockResolvedValue(comp205);

    setupBoardQueries({ openCards: cards205 });
    const baseImpl = mocks.poolQuery.getMockImplementation()!;
    mocks.poolQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM unnest($2::bigint[]) AS want(id)')) {
        return { rows: releaseRows201 };
      }
      return baseImpl(sql, params);
    });

    const preview = await previewReleaseClose(10, adminViewer);
    expect(preview.openCount).toBe(205);
    expect(preview.openTasks).toHaveLength(200);
    expect(preview.openTasksTruncated).toBe(true);
    expect(preview.release?.openVisible).toBe(205);
    expect(preview.release?.openTasks).toHaveLength(200);
    expect(preview.release?.openTasksTruncated).toBe(true);
  });
});

describe('closeReleaseBoard (#491)', () => {
  it('forceLeaveOpen: true не пишет ложный возврат в бэклог и не привязывает оставленную карточку к следующему релизу', async () => {
    const actions: Array<{ sql: string; params: unknown[] }> = [];
    const snap = { value: null as unknown };

    mocks.compositionOf.mockResolvedValue([
      { releaseId: 100, recordId: 101 },
      { releaseId: 100, recordId: 102 },
      { releaseId: 100, recordId: 103 },
    ]);
    setupBoardQueries({
      openCards: [{ id: 101, title: 'Открытая карточка' }],
      linkedIds: [102],
      compRows: [
        { id: 101, title: 'Открытая карточка', onReleaseBoard: true, isVisible: true },
        { id: 102, title: 'Связанная задача', onReleaseBoard: false, isVisible: true },
        { id: 103, title: 'Скрытая карточка на доске', onReleaseBoard: true, isVisible: false },
      ],
      capturedActions: actions,
      capturedSnapshot: snap,
    });

    await closeReleaseBoard(10, adminViewer.userId, { carryoverReleaseId: null, forceLeaveOpen: true }, adminViewer);

    // Карточки 101 и 103 оставлены на доске — ложной записи release_close_backlog нет!
    expect(actions.filter((a) => String(a.params[3] ?? '').includes('release_close_backlog'))).toHaveLength(0);
    // Связанная задача 102 (не на доске) ушла в бэклог.
    expect(mocks.moveLinkedTasksOnReleaseClose).toHaveBeenCalledWith(expect.anything(), 1, 100, null, [102], adminViewer.userId);
    expect(snap.value).toMatchObject({
      summary: { returnedToBacklog: 1, movedToNext: 0, dropped: 0 },
      decisions: [{ recordId: 102, action: 'backlog' }],
    });

    // С carryoverReleaseId: REL_DST.id карточка на доске НЕ привязывается через attachSubtaskToNextRelease.
    mocks.attachSubtaskToNextRelease.mockClear();
    mocks.moveLinkedTasksOnReleaseClose.mockClear();
    await closeReleaseBoard(10, adminViewer.userId, { carryoverReleaseId: REL_DST.id, forceLeaveOpen: true }, adminViewer);
    expect(mocks.attachSubtaskToNextRelease).not.toHaveBeenCalled();
    expect(mocks.moveLinkedTasksOnReleaseClose).toHaveBeenCalledWith(expect.anything(), 1, 100, REL_DST.id, [102], adminViewer.userId);
  });

  it('targetBoardId в decisions шага 2 переносит связанную задачу в целевой релиз (без carryoverReleaseId и поверх него)', async () => {
    const snap = { value: null as unknown };
    mocks.compositionOf.mockResolvedValue([{ releaseId: 100, recordId: 201 }]);
    setupBoardQueries({
      linkedIds: [201],
      compRows: [{ id: 201, title: 'Связанная задача', onReleaseBoard: false, isVisible: true }],
      capturedSnapshot: snap,
    });

    // 1. Без carryoverReleaseId — d.targetBoardId = REL_DST.boardId переносит в REL_DST.id!
    await closeReleaseBoard(10, adminViewer.userId, {
      decisions: [{ recordId: 201, action: 'next_release', targetBoardId: REL_DST.boardId }],
    }, adminViewer);

    expect(mocks.assertBoardAccess).toHaveBeenCalledWith(REL_DST.boardId, adminViewer);
    expect(mocks.moveLinkedTasksOnReleaseClose).toHaveBeenCalledWith(expect.anything(), 1, 100, REL_DST.id, [201], adminViewer.userId);
    expect(snap.value).toMatchObject({
      decisions: [{
        recordId: 201,
        action: 'next_release',
        targetReleaseId: REL_DST.id,
        targetBoardId: REL_DST.boardId,
      }],
    });

    // 2. С carryoverReleaseId: REL_ALT.id и явным targetBoardId: REL_DST.boardId — приоритет у targetBoardId!
    mocks.moveLinkedTasksOnReleaseClose.mockClear();
    await closeReleaseBoard(10, adminViewer.userId, {
      carryoverReleaseId: REL_ALT.id,
      decisions: [{ recordId: 201, action: 'next_release', targetBoardId: REL_DST.boardId }],
    }, adminViewer);
    expect(mocks.moveLinkedTasksOnReleaseClose).toHaveBeenCalledWith(expect.anything(), 1, 100, REL_DST.id, [201], adminViewer.userId);

    // 3. Подзадача вехи (не в linkedSet) с targetBoardId без carryoverReleaseId → attachSubtaskToNextRelease!
    mocks.attachSubtaskToNextRelease.mockClear();
    setupBoardQueries({
      linkedIds: [],
      compRows: [{ id: 205, title: 'Подзадача вехи', parentId: 99, onReleaseBoard: false, isVisible: true }],
    });
    await closeReleaseBoard(10, adminViewer.userId, {
      decisions: [{ recordId: 205, action: 'next_release', targetBoardId: REL_DST.boardId }],
    }, adminViewer);
    expect(mocks.attachSubtaskToNextRelease).toHaveBeenCalledWith(expect.anything(), 1, 100, REL_DST.id, [205], adminViewer.userId);
  });

  it('валидирует targetBoardId: отклоняет чужой продукт (400), закрытую доску (400), недоступную доску (404) и не-релизную доску для шага 2 (400)', async () => {
    mocks.compositionOf.mockResolvedValue([{ releaseId: 100, recordId: 201 }]);
    setupBoardQueries({
      boards: {
        10: { id: 10, name: 'Релиз 1.0', kind: 'milestones', projectId: 50, closedAt: null },
        11: { id: 11, name: 'Релиз 1.1', kind: 'milestones', projectId: 50, closedAt: null },
        20: { id: 20, name: 'Чужой продукт Релиз', kind: 'milestones', projectId: 99, closedAt: null },
        21: { id: 21, name: 'Закрытая доска', kind: 'milestones', projectId: 50, closedAt: '2026-10-01T00:00:00Z' },
        22: { id: 22, name: 'Обычная доска', kind: 'standard', projectId: 50, closedAt: null },
      },
      releaseByBoard: { 10: 100, 11: 101, 20: 999 },
      linkedIds: [201],
      compRows: [{ id: 201, title: 'Связанная задача', onReleaseBoard: false, isVisible: true }],
    });

    // Релиз чужого продукта (release_id=999 не входит в carryTargets) → 400.
    await expect(closeReleaseBoard(10, adminViewer.userId, {
      decisions: [{ recordId: 201, action: 'next_release', targetBoardId: 20 }],
    }, adminViewer)).rejects.toMatchObject({ status: 400 });

    // Закрытая доска → 400.
    await expect(closeReleaseBoard(10, adminViewer.userId, {
      decisions: [{ recordId: 201, action: 'next_release', targetBoardId: 21 }],
    }, adminViewer)).rejects.toMatchObject({ status: 400 });

    // Обычная не-релизная доска для связанной задачи шага 2 → 400 (не пишет фиктивный next_release).
    await expect(closeReleaseBoard(10, adminViewer.userId, {
      decisions: [{ recordId: 201, action: 'next_release', targetBoardId: 22 }],
    }, adminViewer)).rejects.toMatchObject({ status: 400 });

    // Недоступная доска (assertBoardAccess → 404).
    mocks.assertBoardAccess.mockRejectedValueOnce(Object.assign(new Error('Доска не найдена'), { status: 404 }));
    await expect(closeReleaseBoard(10, adminViewer.userId, {
      decisions: [{ recordId: 201, action: 'next_release', targetBoardId: 777 }],
    }, adminViewer)).rejects.toMatchObject({ status: 404 });
  });
});

describe('closeReleaseBoard defaultDecision + RBAC (#660)', () => {
  it('validateDefaultReleaseDecision проверяет причину отмены и нормализует комментарий', () => {
    expect(validateDefaultReleaseDecision(null)).toBeNull();
    expect(validateDefaultReleaseDecision({ action: 'backlog' })).toEqual({ action: 'backlog' });
    expect(() => validateDefaultReleaseDecision({ action: 'drop' })).toThrow('почему задачу не делаем');
    expect(validateDefaultReleaseDecision({ action: 'drop', dropReason: 'outdated', dropNote: '  причина  ' }))
      .toMatchObject({ action: 'drop', dropReason: 'outdated', dropNote: 'причина' });
  });

  it('на обычной доске вех применяет defaultDecision=backlog к карточкам сверх decisions без 409 и проверяет canChange при drop', async () => {
    setupBoardQueries({
      releaseByBoard: {},
      openCards: [
        { id: 301, title: 'Карточка 1' },
        { id: 302, title: 'Карточка 201 (сверх предпросмотра)' },
      ],
    });

    const res = await closeReleaseBoard(10, adminViewer.userId, {
      decisions: [{ recordId: 301, action: 'backlog' }],
      defaultDecision: { action: 'backlog' },
    }, adminViewer);

    expect(res.closedAt).toBeTruthy();
    expect(mocks.detachBoardCardToBacklog).toHaveBeenCalledTimes(2);
    expect(mocks.detachBoardCardToBacklog).toHaveBeenCalledWith(expect.anything(), 1, 10, 'Релиз 1.0', 301, adminViewer.userId);
    expect(mocks.detachBoardCardToBacklog).toHaveBeenCalledWith(expect.anything(), 1, 10, 'Релиз 1.0', 302, adminViewer.userId);

    // Обычная доска вех + defaultDecision=drop с карточкой canChange=false → 403!
    setupBoardQueries({
      releaseByBoard: {},
      openCards: [
        { id: 301, title: 'Своя карточка', canChange: true },
        { id: 302, title: 'Чужая карточка', canChange: false },
      ],
    });
    await expect(closeReleaseBoard(10, memberViewer.userId, {
      defaultDecision: { action: 'drop', dropReason: 'outdated' },
    }, memberViewer)).rejects.toMatchObject({ status: 403 });
  });

  it('при defaultDecision=drop в релизе продукта отменяет только видимые редактируемые задачи, НЕ отменяет скрытые и отклоняет чужие (403)', async () => {
    mocks.compositionOf.mockResolvedValue([
      { releaseId: 100, recordId: 401 },
      { releaseId: 100, recordId: 402 },
    ]);

    // 1. Видимая задача с canChange=false → 403 при попытке массово отменить от member.
    setupBoardQueries({
      linkedIds: [401, 402],
      compRows: [
        { id: 401, title: 'Чужая видимая задача', isVisible: true, canChange: false },
        { id: 402, title: 'Секретная задача', isVisible: false, canChange: false },
      ],
    });
    await expect(closeReleaseBoard(10, memberViewer.userId, {
      carryoverReleaseId: REL_DST.id,
      defaultDecision: { action: 'drop', dropReason: 'outdated' },
    }, memberViewer)).rejects.toMatchObject({ status: 403 });
    expect(mocks.dropTaskFromRelease).not.toHaveBeenCalled();

    // 2. Видимая задача с canChange=true отменяется, а скрытая (isVisible=false) НЕ отменяется — идёт по carryoverReleaseId.
    setupBoardQueries({
      linkedIds: [401, 402],
      compRows: [
        { id: 401, title: 'Видимая редактируемая', isVisible: true, canChange: true },
        { id: 402, title: 'Секретная задача', isVisible: false, canChange: false },
      ],
    });
    await closeReleaseBoard(10, adminViewer.userId, {
      carryoverReleaseId: REL_DST.id,
      defaultDecision: { action: 'drop', dropReason: 'outdated', closeChildren: true },
    }, adminViewer);

    expect(mocks.dropTaskFromRelease).toHaveBeenCalledTimes(1);
    expect(mocks.dropTaskFromRelease).toHaveBeenCalledWith(
      expect.anything(),
      1,
      100,
      'Релиз 1.0',
      expect.objectContaining({ recordId: 401, action: 'drop', dropReason: 'outdated', closeChildren: true }),
      adminViewer.userId,
      adminViewer,
    );
    expect(mocks.moveLinkedTasksOnReleaseClose).toHaveBeenCalledWith(
      expect.anything(),
      1,
      100,
      REL_DST.id,
      [402],
      adminViewer.userId,
    );

    // 3. Роль без права edit на task → 403 до транзакции.
    mocks.can.mockResolvedValueOnce(false);
    await expect(closeReleaseBoard(10, memberViewer.userId, {
      carryoverReleaseId: null,
      defaultDecision: { action: 'drop', dropReason: 'outdated' },
    }, memberViewer)).rejects.toMatchObject({ status: 403 });
  });
});

describe('closeReleaseBoard security hardening (Wave 4 HIGH-1, HIGH-2, LOW-3)', () => {
  it('HIGH-1: отклоняет не-релизный targetBoardId и carryoverBoardId до транзакции (без оракула скрытых задач)', async () => {
    const txQueries: Array<{ sql: string; params: unknown[] }> = [];
    setupBoardQueries({
      boards: {
        10: { id: 10, name: 'Релиз 1.0', kind: 'milestones', projectId: 50, closedAt: null },
        11: { id: 11, name: 'Релиз 1.1', kind: 'milestones', projectId: 50, closedAt: null },
        20: { id: 20, name: 'Чужой продукт Релиз', kind: 'milestones', projectId: 99, closedAt: null },
        22: { id: 22, name: 'Обычная доска', kind: 'standard', projectId: 50, closedAt: null },
      },
      releaseByBoard: { 10: 100, 11: 101, 20: 999 },
      // В составе релиза вообще нет задачи 999999 — раньше такой запрос проходил валидацию
      // и отличался от существующей скрытой задачи, создавая оракул существования.
      linkedIds: [],
      compRows: [],
      capturedTxQueries: txQueries,
    });

    await expect(closeReleaseBoard(10, adminViewer.userId, {
      decisions: [{ recordId: 999999, action: 'next_release', targetBoardId: 22 }],
    }, adminViewer)).rejects.toMatchObject({ status: 400 });

    // Транзакция даже не открывалась — оракул невозможен.
    expect(txQueries).toHaveLength(0);
    expect(mocks.lockReleaseTasks).not.toHaveBeenCalled();

    // Аналогично для carryoverBoardId на не-релизную доску или релиз чужого продукта.
    await expect(closeReleaseBoard(10, adminViewer.userId, {
      carryoverReleaseId: null,
      carryoverBoardId: 22,
    }, adminViewer)).rejects.toMatchObject({ status: 400 });
    await expect(closeReleaseBoard(10, adminViewer.userId, {
      carryoverReleaseId: null,
      carryoverBoardId: 20,
    }, adminViewer)).rejects.toMatchObject({ status: 400 });
    expect(txQueries).toHaveLength(0);
  });

  it('HIGH-1: игнорирует индивидуальные decisions[] для скрытых задач на шаге 2 (backlog, next_release, forceLeaveOpen)', async () => {
    const actions: Array<{ sql: string; params: unknown[] }> = [];
    mocks.compositionOf.mockResolvedValue([
      { releaseId: 100, recordId: 501 },
      { releaseId: 100, recordId: 502 },
      { releaseId: 100, recordId: 503 },
    ]);
    setupBoardQueries({
      linkedIds: [501, 502],
      compRows: [
        { id: 501, title: 'Скрытая задача A', onReleaseBoard: false, isVisible: false, canChange: false },
        { id: 502, title: 'Скрытая задача B', onReleaseBoard: false, isVisible: false, canChange: false },
        { id: 503, title: 'Скрытая карточка на доске', onReleaseBoard: true, isVisible: false, canChange: false },
      ],
      capturedActions: actions,
    });

    await closeReleaseBoard(10, adminViewer.userId, {
      carryoverReleaseId: REL_DST.id,
      forceLeaveOpen: true,
      decisions: [
        { recordId: 501, action: 'backlog' },
        { recordId: 502, action: 'next_release', targetReleaseId: REL_ALT.id },
        { recordId: 503, action: 'backlog' },
      ],
    }, adminViewer);

    // Обе скрытые связанные задачи пошли по общему carryoverReleaseId (REL_DST.id), а не по decisions[].
    expect(mocks.moveLinkedTasksOnReleaseClose).toHaveBeenCalledWith(
      expect.anything(), 1, 100, REL_DST.id, [501], adminViewer.userId,
    );
    expect(mocks.moveLinkedTasksOnReleaseClose).toHaveBeenCalledWith(
      expect.anything(), 1, 100, REL_DST.id, [502], adminViewer.userId,
    );
    expect(mocks.moveLinkedTasksOnReleaseClose).not.toHaveBeenCalledWith(
      expect.anything(), 1, 100, null, [501], expect.anything(),
    );
    expect(mocks.moveLinkedTasksOnReleaseClose).not.toHaveBeenCalledWith(
      expect.anything(), 1, 100, REL_ALT.id, [502], expect.anything(),
    );
    // Скрытая карточка на доске при forceLeaveOpen осталась нетронутой (explicit backlog проигнорирован).
    expect(actions.filter((a) => String(a.params[3] ?? '').includes('release_close_backlog'))).toHaveLength(0);
  });

  it('HIGH-2: отклоняет targetBoardId / carryoverBoardId без прав записи (нет task:edit, наблюдатель проекта, чужой проект без manage)', async () => {
    const txQueries: Array<{ sql: string; params: unknown[] }> = [];
    setupBoardQueries({
      boards: {
        10: { id: 10, name: 'Вехи проекта A', kind: 'milestones', projectId: 50, closedAt: null },
        11: { id: 11, name: 'Доска проекта A', kind: 'standard', projectId: 50, closedAt: null },
        30: { id: 30, name: 'Чужая открытая доска', kind: 'standard', projectId: 99, closedAt: null },
      },
      releaseByBoard: {},
      openCards: [{ id: 601, title: 'Карточка' }],
      capturedTxQueries: txQueries,
    });

    // 1. Роль без права edit на task → 403 при переносе на целевую доску.
    mocks.can.mockResolvedValueOnce(false);
    await expect(closeReleaseBoard(10, memberViewer.userId, {
      carryoverBoardId: 11,
    }, memberViewer)).rejects.toMatchObject({ status: 403 });
    expect(txQueries).toHaveLength(0);

    // 2. Наблюдатель (auditor) на целевом проекте → 403.
    mocks.isRecordAuditor.mockResolvedValueOnce(true);
    await expect(closeReleaseBoard(10, memberViewer.userId, {
      decisions: [{ recordId: 601, action: 'next_release', targetBoardId: 11 }],
    }, memberViewer)).rejects.toMatchObject({ status: 403 });
    expect(txQueries).toHaveLength(0);

    // 3. Перенос на доску другого проекта (projectId 99 !== 50) требует assertBoardManage → 403 при отказе.
    mocks.assertBoardManage.mockRejectedValueOnce(Object.assign(new Error('Нет права управлять доской'), { status: 403 }));
    await expect(closeReleaseBoard(10, memberViewer.userId, {
      decisions: [{ recordId: 601, action: 'next_release', targetBoardId: 30 }],
    }, memberViewer)).rejects.toMatchObject({ status: 403 });
    expect(mocks.assertBoardManage).toHaveBeenCalledWith(30, memberViewer);
    expect(txQueries).toHaveLength(0);

    // 4. Внутри того же проекта (projectId 50 === 50) участник с правом edit НЕ блокируется через assertBoardManage.
    mocks.assertBoardManage.mockClear();
    const okRes = await closeReleaseBoard(10, memberViewer.userId, {
      carryoverBoardId: 11,
    }, memberViewer);
    expect(okRes.closedAt).toBeTruthy();
    expect(mocks.assertBoardManage).not.toHaveBeenCalled();
  });

  it('HIGH-2: вызывает assertSafeProjectDetach в moveBoardCardToTarget до снятия карточки при переносе в другой проект', async () => {
    const txQueries: Array<{ sql: string; params: unknown[] }> = [];
    setupBoardQueries({
      boards: {
        10: { id: 10, name: 'Приватные вехи', kind: 'milestones', projectId: 50, closedAt: null },
        30: { id: 30, name: 'Открытая доска', kind: 'standard', projectId: 99, closedAt: null },
      },
      releaseByBoard: {},
      openCards: [{ id: 701, title: 'Приватная карточка' }],
      capturedTxQueries: txQueries,
    });

    // 1. Когда assertSafeProjectDetach отказывает — перенос прерывается с 400 ДО DELETE FROM record_locations!
    mocks.assertSafeProjectDetach.mockRejectedValueOnce(
      Object.assign(new Error('Перенос изменит видимость задачи. Сначала укажите её исходный проект.'), { status: 400 }),
    );
    await expect(closeReleaseBoard(10, adminViewer.userId, {
      carryoverBoardId: 30,
    }, adminViewer)).rejects.toMatchObject({ status: 400 });

    expect(mocks.assertSafeProjectDetach).toHaveBeenCalledWith(expect.anything(), 10, 701, 99);
    expect(txQueries.some((q) => q.sql.includes('DELETE FROM record_locations'))).toBe(false);

    // 2. Когда assertSafeProjectDetach разрешает — перед DELETE сохраняется приватный project_id для задач без project_id.
    txQueries.length = 0;
    mocks.assertSafeProjectDetach.mockClear();
    await closeReleaseBoard(10, adminViewer.userId, {
      carryoverBoardId: 30,
    }, adminViewer);

    expect(mocks.assertSafeProjectDetach).toHaveBeenCalledWith(expect.anything(), 10, 701, 99);
    const keepIdx = txQueries.findIndex((q) => q.sql.includes('UPDATE records r SET project_id = b.project_id'));
    const delIdx = txQueries.findIndex((q) => q.sql.includes('DELETE FROM record_locations'));
    expect(keepIdx).toBeGreaterThan(-1);
    expect(delIdx).toBeGreaterThan(keepIdx);

    // 3. Внутри одного проекта assertSafeProjectDetach не вызывается.
    txQueries.length = 0;
    mocks.assertSafeProjectDetach.mockClear();
    setupBoardQueries({
      boards: {
        10: { id: 10, name: 'Вехи 1', kind: 'milestones', projectId: 50, closedAt: null },
        11: { id: 11, name: 'Вехи 2', kind: 'milestones', projectId: 50, closedAt: null },
      },
      releaseByBoard: {},
      openCards: [{ id: 702, title: 'Карточка того же проекта' }],
      capturedTxQueries: txQueries,
    });
    await closeReleaseBoard(10, adminViewer.userId, { carryoverBoardId: 11 }, adminViewer);
    expect(mocks.assertSafeProjectDetach).not.toHaveBeenCalled();
  });

  it('LOW-3: оборачивает closeReleaseBoard в runWithActorPermissions при переданном viewer и не оборачивает без viewer', async () => {
    setupBoardQueries({ releaseByBoard: {}, openCards: [] });

    await closeReleaseBoard(10, adminViewer.userId, {}, adminViewer);
    expect(mocks.runWithActorPermissions).toHaveBeenCalledWith(adminViewer.userId, expect.any(Function));

    mocks.runWithActorPermissions.mockClear();
    await closeReleaseBoard(10, adminViewer.userId, {});
    expect(mocks.runWithActorPermissions).not.toHaveBeenCalled();
  });
});
