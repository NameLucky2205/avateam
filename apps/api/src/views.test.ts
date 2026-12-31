import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  txQuery: vi.fn(),
  tx: vi.fn(),
  accountId: vi.fn(),
  assertBoardAccess: vi.fn(),
}));

vi.mock('./db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));

vi.mock('./metamodel.js', () => ({
  accountId: mocks.accountId,
}));

vi.mock('./dev/boards.js', () => ({
  assertBoardAccess: mocks.assertBoardAccess,
}));

import { createView, deleteView, listViews, parseBoardScope, updateView } from './views.js';

const memberViewer = { userId: 10, role: 'member' as const, isStaff: true };
const adminViewer = { userId: 1, role: 'admin' as const, isStaff: true };

beforeEach(() => {
  mocks.query.mockReset();
  mocks.txQuery.mockReset();
  mocks.tx.mockReset().mockImplementation(async (fn) => fn({ query: mocks.txQuery }));
  mocks.accountId.mockReset().mockResolvedValue(1);
  mocks.assertBoardAccess.mockReset().mockResolvedValue(undefined);
});

describe('#154: сохранённые виды досок на базе saved_views', () => {
  it('parseBoardScope разбирает только валидные board:<id>', () => {
    expect(parseBoardScope('board:42')).toBe(42);
    expect(parseBoardScope('board:0')).toBeNull();
    expect(parseBoardScope('board:abc')).toBeNull();
    expect(parseBoardScope('task')).toBeNull();
    expect(parseBoardScope(null)).toBeNull();
  });

  it('listViews для обычного типа фильтрует scope IS NULL и не ломает списочные фильтры', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ id: 1, name: 'Мои задачи', objectTypeKey: 'task', conditions: { logic: 'AND' }, view: 'list' }],
    });

    const list = await listViews(10, 'task', memberViewer);
    expect(mocks.assertBoardAccess).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls[0]![0]).toContain('v.scope IS NULL');
    expect(list).toEqual([
      { id: 1, name: 'Мои задачи', objectTypeKey: 'task', conditions: { logic: 'AND' }, view: 'list' },
    ]);
  });

  it('listViews для board:<id> проверяет доступ к доске и возвращает личные + общие виды', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [
        {
          id: 5, name: 'Мой фокус', objectTypeKey: 'task', scope: 'board:7',
          isShared: false, userId: 10,
          conditions: { assigneeId: 10, priority: 1, search: '', groupBy: null, hideEmpty: true },
          view: 'board',
        },
        {
          id: 6, name: 'Баги спринта', objectTypeKey: 'task', scope: 'board:7',
          isShared: true, userId: 2,
          conditions: { assigneeId: null, priority: 1, search: 'bug', groupBy: 'assignee', hideEmpty: false },
          view: 'board',
        },
      ],
    });

    const list = await listViews(10, 'board:7', memberViewer);
    expect(mocks.assertBoardAccess).toHaveBeenCalledWith(7, memberViewer);
    expect(list).toEqual([
      {
        id: 5, name: 'Мой фокус', objectTypeKey: 'board:7', scope: 'board:7',
        isShared: false, ownerId: 10, canDelete: true,
        conditions: { assigneeId: 10, priority: 1, search: '', groupBy: null, hideEmpty: true },
        view: 'board',
      },
      {
        id: 6, name: 'Баги спринта', objectTypeKey: 'board:7', scope: 'board:7',
        isShared: true, ownerId: 2, canDelete: false,
        conditions: { assigneeId: null, priority: 1, search: 'bug', groupBy: 'assignee', hideEmpty: false },
        view: 'board',
      },
    ]);
  });

  it('createView создаёт общий вид доски с фильтрами и проверяет дубликаты', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ otId: 3 }] }); // boards.object_type_id
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // advisory lock
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // dup check
      .mockResolvedValueOnce({
        rows: [{
          id: 99, name: 'Срочные', view: 'board',
          conditions: { assigneeId: null, priority: 1, search: '', groupBy: null, hideEmpty: true },
          scope: 'board:7', isShared: true, userId: 10,
        }],
      });

    const created = await createView(10, {
      name: '  Срочные  ',
      scope: 'board:7',
      isShared: true,
      conditions: { assigneeId: null, priority: 1, search: '', groupBy: null, hideEmpty: true },
    }, memberViewer);

    expect(mocks.assertBoardAccess).toHaveBeenCalledWith(7, memberViewer);
    expect(created).toMatchObject({
      id: 99,
      name: 'Срочные',
      scope: 'board:7',
      isShared: true,
      ownerId: 10,
      canDelete: true,
      view: 'board',
    });
  });

  it('createView возвращает 409 при дубликате названия вида на доске', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ otId: 3 }] });
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] });

    await expect(createView(10, {
      name: 'Срочные',
      scope: 'board:7',
      conditions: {},
    }, memberViewer)).rejects.toMatchObject({ status: 409 });
  });

  it('updateView запрещает участнику править чужой общий вид, но разрешает автору', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: 6, name: 'Баги', objectTypeKey: 'task', scope: 'board:7',
        isShared: true, userId: 2, conditions: {}, view: 'board',
      }],
    });
    await expect(updateView(10, 6, { isShared: false }, memberViewer))
      .rejects.toMatchObject({ status: 403 });

    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: 5, name: 'Мой вид', objectTypeKey: 'task', scope: 'board:7',
        isShared: false, userId: 10, conditions: {}, view: 'board',
      }],
    });
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({
        rows: [{
          id: 5, name: 'Мой вид', scope: 'board:7', isShared: true,
          userId: 10, conditions: {}, view: 'board',
        }],
      });

    const updated = await updateView(10, 5, { isShared: true }, memberViewer);
    expect(updated.isShared).toBe(true);
  });

  it('проверяет новые условия досок при создании и изменении', async () => {
    await expect(createView(10, {
      name: 'Фокус', scope: 'board:7', conditions: { assigneeIds: [1, -3] },
    }, memberViewer)).rejects.toThrow();
    for (const conditions of [{ blocker: 'other' }, { git: 'broken' }, { discipline: 'invalid-disc' }]) {
      mocks.query.mockResolvedValueOnce({ rows: [{ id: 5, name: 'Фокус', scope: 'board:7', userId: 10 }] });
      await expect(updateView(10, 5, { conditions }, memberViewer)).rejects.toThrow();
    }
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('#599: принимает и сохраняет условие discipline: none для фильтра «Без направления»', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ otId: 3 }] });
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({
        rows: [{
          id: 105, name: 'Без направления', view: 'board',
          conditions: { assigneeId: null, priority: null, discipline: 'none', search: '', groupBy: null, hideEmpty: false },
          scope: 'board:7', isShared: false, userId: 10,
        }],
      });

    const created = await createView(10, {
      name: 'Без направления',
      scope: 'board:7',
      conditions: { assigneeId: null, priority: null, discipline: 'none', search: '', groupBy: null, hideEmpty: false },
    }, memberViewer);

    expect(created.conditions).toMatchObject({ discipline: 'none' });
    expect(mocks.txQuery.mock.calls[2]![1]).toContain(
      JSON.stringify({ assigneeId: null, priority: null, discipline: 'none', search: '', groupBy: null, hideEmpty: false }),
    );
  });

  it('при замене нельзя удалять фильтр другой доски', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ otId: 3 }] });
    mocks.txQuery.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: 14, scope: 'board:7' }] }).mockResolvedValueOnce({ rowCount: 0 });
    await expect(createView(1, {
      name: 'Общий', scope: 'board:7', replaces: 6, conditions: { assigneeIds: [5, 6], blocker: 'blocked', git: 'has-mr' },
    }, adminViewer)).rejects.toMatchObject({ status: 404 });
    expect(mocks.txQuery).toHaveBeenLastCalledWith(expect.stringContaining('scope=$5'), [6, 1, 1, true, 'board:7']);
  });

  it('без доступа к доске запрещено удалять даже свой вид', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ scope: 'board:7' }] });
    mocks.assertBoardAccess.mockRejectedValueOnce(Object.assign(new Error('Нет доступа'), { status: 404 }));
    await expect(deleteView(10, 5, memberViewer)).rejects.toMatchObject({ status: 404 });
    expect(mocks.assertBoardAccess).toHaveBeenCalledWith(7, memberViewer);
    expect(mocks.query).toHaveBeenCalledOnce();
    expect(mocks.query.mock.calls[0]![0]).toContain('SELECT scope');
  });

  it('deleteView позволяет admin удалять общие виды доски, а member — только свои', async () => {
    mocks.query.mockResolvedValue({ rows: [{ scope: 'board:7' }] });
    await deleteView(10, 5, memberViewer);
    expect(mocks.query).toHaveBeenLastCalledWith(expect.stringContaining('DELETE FROM saved_views'), [5, 10, 1, false, 'board:7']);
    await deleteView(1, 6, adminViewer);
    expect(mocks.query).toHaveBeenLastCalledWith(expect.stringContaining('is_shared=true'), [6, 1, 1, true, 'board:7']);
  });
});
