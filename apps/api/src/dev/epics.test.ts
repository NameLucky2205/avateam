import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  can: vi.fn(),
  recordReadScopeSql: vi.fn(),
  releaseHeads: vi.fn(),
  markCarried: vi.fn(),
  productsOfProjects: vi.fn(),
  assertProjectAccess: vi.fn(),
  readScopeForRecords: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  visibleProjectTitles: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../records.js', () => ({ recordReadScopeSql: mocks.recordReadScopeSql }));
vi.mock('./product-releases.js', () => ({ releaseHeads: mocks.releaseHeads }));
vi.mock('./product-release-actions.js', () => ({ markCarried: mocks.markCarried }));
vi.mock('./products.js', () => ({ productsOfProjects: mocks.productsOfProjects }));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
  readScopeForRecords: mocks.readScopeForRecords,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: ReadonlyMap<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));
vi.mock('./visible-projects.js', () => ({ visibleProjectTitles: mocks.visibleProjectTitles }));

import {
  addEpicToRelease,
  assertEpicLaunchable,
  carryOverEpic,
  createDevEpic,
  getDevEpic,
  launchDevEpic,
  linkEpicTasks,
  listDevEpics,
} from './epics.js';

const staffViewer = { userId: 5, role: 'member' as const, isStaff: true };
const externalViewer = { userId: 9, role: 'member' as const, isStaff: false };

function rawEpic(over: Record<string, unknown> = {}) {
  return {
    id: '10',
    releaseId: '100',
    projectId: '62459',
    title: 'Обновление биллинга',
    outcomeDescription: 'Автоматическое выставление счетов без ручной сверки',
    ownerId: '5',
    ownerName: 'Антон',
    status: 'draft',
    createdBy: '5',
    createdByName: 'Антон',
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    ...over,
  };
}

const release100 = {
  id: 100, boardId: 1000, name: 'Релиз 2.0', version: '2.0', endsOn: '2026-12-30',
  closedAt: null, productId: 62459, productName: 'Team ERP',
};
const release101 = {
  id: 101, boardId: 1001, name: 'Релиз 2.1', version: '2.1', endsOn: '2027-01-20',
  closedAt: null, productId: 62459, productName: 'Team ERP',
};

describe('dev/epics (#414)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.can.mockResolvedValue(true);
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.readScopeForRecords.mockResolvedValue(undefined);
    mocks.assertProjectAccess.mockResolvedValue(undefined);
    mocks.productsOfProjects.mockResolvedValue(new Map([[62459, 62459]]));
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[501, 'ERP'], [502, 'MOB']]));
    mocks.visibleProjectTitles.mockResolvedValue(new Map([[62459, 'Team ERP'], [70000, 'Mobile']]));
    mocks.releaseHeads.mockResolvedValue([release100]);
    mocks.markCarried.mockResolvedValue(undefined);
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => unknown) => fn({ query: mocks.txQuery }));
  });

  it('не пускает внешних пользователей', async () => {
    await expect(listDevEpics(externalViewer, { releaseId: 100 })).rejects.toMatchObject({ status: 403 });
  });

  it('assertEpicLaunchable требует и releaseId, и непустое outcomeDescription (HTTP 400)', () => {
    expect(() => assertEpicLaunchable(null, 'Результат')).toThrow();
    expect(() => assertEpicLaunchable(100, '   ')).toThrow();
    expect(() => assertEpicLaunchable(100, 'Ожидаемый результат')).not.toThrow();
  });

  it('возвращает эпики релиза с прогрессом done/total и разбивкой по проектам', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [rawEpic()] })
      .mockResolvedValueOnce({ rows: [{ epicId: '10', recordId: '501' }, { epicId: '10', recordId: '502' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: '501', title: 'Бэкенд счетов', projectId: '62459', statusKey: 'done', statusName: 'Выполнена',
            closed: true, sprintName: 'Спринт 12', sprintProjectId: '62459', assigneeName: 'Иван',
          },
          {
            id: '502', title: 'Экран оплаты', projectId: '70000', statusKey: 'in_progress', statusName: 'В работе',
            closed: false, sprintName: 'Мобильный спринт 4', sprintProjectId: '70000', assigneeName: 'Ольга',
          },
        ],
      });

    const res = await listDevEpics(staffViewer, { releaseId: 100 });
    expect(res.items).toHaveLength(1);
    const epic = res.items[0]!;
    expect(epic.doneCount).toBe(1);
    expect(epic.totalCount).toBe(2);
    expect(epic.percent).toBe(50);
    expect(epic.projects).toHaveLength(2);
    expect(epic.tasks[0]!.sprintName).toBe('Спринт 12');
    expect(epic.tasks[1]!.sprintName).toBe('Мобильный спринт 4');
  });

  it('запрещает запуск эпика без релиза или без описания ожидаемого результата (HTTP 400)', async () => {
    // Без релиза
    mocks.query.mockResolvedValueOnce({ rows: [rawEpic({ releaseId: null })] });
    await expect(launchDevEpic(10, staffViewer)).rejects.toMatchObject({ status: 400 });

    // Без описания ожидаемого результата
    mocks.query.mockResolvedValueOnce({ rows: [rawEpic({ outcomeDescription: '   ' })] });
    await expect(launchDevEpic(10, staffViewer)).rejects.toMatchObject({ status: 400 });

    // Попытка сразу создать active-эпик без описания → 400
    await expect(
      createDevEpic({ releaseId: 100, title: 'Эпик', outcomeDescription: '', status: 'active' }, staffViewer),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('успешно запускает эпик с релизом и описанием результата и добавляет открытые задачи в релиз', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [rawEpic({ status: 'draft' })] })
      .mockResolvedValueOnce({ rows: [rawEpic({ status: 'active' })] })
      .mockResolvedValueOnce({ rows: [] });
    mocks.txQuery
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // UPDATE dev_epics
      .mockResolvedValueOnce({ rowCount: 2, rows: [] }); // INSERT dev_release_tasks

    const launched = await launchDevEpic(10, staffViewer);
    expect(launched.status).toBe('active');
    expect(mocks.txQuery).toHaveBeenCalledTimes(2);
    expect(String(mocks.txQuery.mock.calls[1]![0])).toContain('INSERT INTO dev_release_tasks');
  });

  it('linkEpicTasks привязывает задачи в dev_epic_tasks, не трогая их проекты и спринты', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [rawEpic()] })
      .mockResolvedValueOnce({ rows: [{ id: '501' }, { id: '502' }] })
      .mockResolvedValueOnce({ rows: [rawEpic()] })
      .mockResolvedValueOnce({ rows: [] });
    mocks.txQuery.mockResolvedValue({ rowCount: 2, rows: [] });

    await linkEpicTasks(10, [501, 502], staffViewer);
    const sqls = mocks.txQuery.mock.calls.map((c) => String(c[0]));
    expect(sqls[0]).toContain('INSERT INTO dev_epic_tasks');
    expect(sqls.some((s) => s.includes('UPDATE records'))).toBe(false);
    expect(sqls.some((s) => s.includes('dev_sprint_records'))).toBe(false);
  });

  it('addEpicToRelease привязывает эпик и его задачи к открытому релизу', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [rawEpic({ releaseId: null })] })
      .mockResolvedValueOnce({ rows: [rawEpic({ releaseId: '100' })] })
      .mockResolvedValueOnce({ rows: [] });
    mocks.txQuery
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] }) // open board check
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // UPDATE dev_epics
      .mockResolvedValueOnce({ rowCount: 2, rows: [] }); // INSERT dev_release_tasks

    const updated = await addEpicToRelease(10, 100, staffViewer);
    expect(updated.releaseId).toBe(100);
    expect(mocks.txQuery).toHaveBeenCalledTimes(3);
  });

  it('carryOverEpic переносит эпик и ТОЛЬКО открытые задачи в следующий релиз, оставляя закрытые в прежнем', async () => {
    mocks.releaseHeads
      .mockResolvedValueOnce([release100]) // assertEpicVisible
      .mockResolvedValueOnce([release101]) // requireVisibleRelease(target)
      .mockResolvedValueOnce([release101]); // enrichEpics
    mocks.query
      .mockResolvedValueOnce({ rows: [rawEpic({ releaseId: '100', status: 'active' })] })
      .mockResolvedValueOnce({ rows: [rawEpic({ releaseId: '101', status: 'active' })] })
      .mockResolvedValueOnce({ rows: [] });

    mocks.txQuery
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] }) // open target board
      .mockResolvedValueOnce({ rows: [{ id: '10' }] }) // FOR UPDATE dev_epics
      .mockResolvedValueOnce({
        rows: [
          { recordId: '501', open: false }, // закрытая задача — должна остаться в релизе 100!
          { recordId: '502', open: true }, // открытая задача — должна уйти в релиз 101!
          { recordId: '503', open: true }, // открытая задача — должна уйти в релиз 101!
        ],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // UPDATE dev_epics SET release_id = 101
      .mockResolvedValueOnce({ rowCount: 2, rows: [] }) // UPDATE dev_release_tasks removed_at (ТОЛЬКО [502, 503])
      .mockResolvedValueOnce({ rowCount: 2, rows: [] }); // INSERT dev_release_tasks (ТОЛЬКО [502, 503])

    const res = await carryOverEpic(10, 101, staffViewer);
    expect(res.fromReleaseId).toBe(100);
    expect(res.targetReleaseId).toBe(101);
    expect(res.movedTaskIds).toEqual([502, 503]);
    expect(res.keptClosedTaskIds).toEqual([501]);

    // Проверяем, что из прежнего релиза сняты и в новый добавлены строго [502, 503], без 501.
    expect(mocks.txQuery.mock.calls[4]![1]).toEqual([1, 100, 5, [502, 503]]);
    expect(mocks.txQuery.mock.calls[5]![1]).toEqual([1, 101, 5, [502, 503]]);
    expect(mocks.markCarried).toHaveBeenCalledWith(expect.anything(), 100, 101, [502, 503], 5);
  });

  it('carryOverEpic отклоняет перенос в тот же релиз (400) и getDevEpic возвращает 404 для отсутствующего', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [rawEpic({ releaseId: '100' })] });
    await expect(carryOverEpic(10, 100, staffViewer)).rejects.toMatchObject({ status: 400 });

    mocks.query.mockResolvedValueOnce({ rows: [] });
    await expect(getDevEpic(999, staffViewer)).rejects.toMatchObject({ status: 404 });
  });
});
