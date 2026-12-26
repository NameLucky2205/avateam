import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const { query, transactionQuery, transaction, projectAccess, projectVisibility, projectScopeChange, createRecord, readScope } = vi.hoisted(() => ({
  query: vi.fn(), transactionQuery: vi.fn(), transaction: vi.fn(), projectAccess: vi.fn(),
  projectVisibility: vi.fn(), projectScopeChange: vi.fn(), createRecord: vi.fn(), readScope: vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query }, tx: transaction }));
// accountTimezone — граница «просрочено» (overdue.ts) считается в поясе организации.
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'Europe/Moscow' }));
vi.mock('../records.js', () => ({
  recordReadScopeSql: readScope, setStatusInTransaction: vi.fn(), createRecord,
}));
// Имя доски проверяется отдельно (board-name.test.ts, GitLab #146).
vi.mock('./board-name.js', () => ({ assertBoardNameFree: async () => undefined, assertBoardRenameFree: async () => undefined }));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: projectAccess,
  getProjectVisibility: projectVisibility,
  assertProjectScopeChange: projectScopeChange,
  projectVisibilitySql: (project: string, user: string) => `project_acl_visible(${project}, ${user})`,
  // Видимость проектов — списком заранее (readScopeOf): здесь закрытый проект 5.
  readScopeOf: async () => ({ hiddenIds: [5] }),
  ownReadScope: async () => ({ hiddenIds: [5] }),
  notHiddenSql: (id: string, hidden: number[], params: unknown[]) => `project_not_hidden(${id}, $${params.push(hidden)})`,
}));
import {
  archiveBoards, assertBoardAccess, boardCards, boardCandidates, boardResults, boardTaskPage,
  createBoard, createCardInColumn, listBoards, moveRecord, myCards, removeCard, updateBoard,
} from './boards.js';
import { projectDetail, projectRows } from './project-analytics.js';

const row = (rows: unknown[]) => ({ rows, rowCount: rows.length });
const viewer: Viewer = { userId: 81, role: 'member', isStaff: true };
const notFound = () => Object.assign(new Error('Проект не найден'), { status: 404 });
/** Строка права управления доской (assertBoardManage, GitLab #133): смотрящий — её создатель. */
const managedBy = (createdBy: number, projectId: number | null = 7, ownerId: number | null = 90) =>
  row([{ createdBy, projectId, ownerId }]);

beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValue(row([]));
  transactionQuery.mockResolvedValue(row([]));
  transaction.mockImplementation(async run => run({ query: transactionQuery }));
  projectAccess.mockResolvedValue(undefined);
  projectVisibility.mockResolvedValue({ mode: 'all', userIds: [], ownerId: 81, canManage: true });
  projectScopeChange.mockResolvedValue(undefined);
  readScope.mockImplementation((actor: Viewer, params: unknown[]) => {
    params.push(actor.userId);
    return `AND record_acl_visible(r.id, $${params.length})`;
  });
});

describe('доски наследуют видимость проекта', () => {
  it.each(['owner', 'admin', 'member'] as const)('не отдаёт карточки скрытого проекта роли %s', async role => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }]));
    projectAccess.mockRejectedValueOnce(notFound());
    await expect(boardCards(3, { ...viewer, role })).rejects.toMatchObject({ status: 404 });
    expect(query).toHaveBeenCalledTimes(1);
    expect(projectAccess).toHaveBeenCalledWith(7, { ...viewer, role });
  });

  it('доска без проекта доступна без запроса прав чужого проекта', async () => {
    query.mockResolvedValueOnce(row([{ projectId: null }]));
    await expect(assertBoardAccess(3, viewer)).resolves.toBeUndefined();
    expect(projectAccess).not.toHaveBeenCalled();
  });

  it('фильтрует список, личные карточки, результаты и счётчик по текущему пользователю', async () => {
    // Срез «мои» — явно: без параметра на досках теперь «все» (GitLab #148).
    await listBoards(7, viewer, { taskScope: 'mine' });
    const [sql, params] = query.mock.calls[0]!;
    // Закрытые проекты — готовым списком (readScopeOf), а не обходом в запросе.
    expect(sql).toContain('project_not_hidden(b.project_id, $4)');
    expect(sql).toContain('record_acl_visible(r.id, $5)');
    expect(sql).toContain('CASE WHEN pa.project_id IS NOT NULL THEN COALESCE(pa.owner_id = $3, false)');
    expect(params).toEqual([1, 7, 81, [5], 81, false, 81]);
    expect(readScope).toHaveBeenCalledWith(viewer, expect.any(Array), { hiddenIds: [5] });
    await myCards(81, false, viewer);
    expect(query.mock.calls[1]![0]).toContain('project_not_hidden(b.project_id, $4)');
    expect(query.mock.calls[1]![0]).toContain('record_acl_visible(r.id, $5)');
    await boardResults(12, { ...viewer, role: 'owner' });
    expect(query.mock.calls[2]![0]).toContain('project_acl_visible(b.project_id, $3)');
  });

  it('выбирает одну доступную доску задачи до пагинации и проверяет поля, проект и запись (#151)', async () => {
    query.mockResolvedValueOnce(row([{ id: 21, total: 342, dueAt: null, boardId: 7 }]));
    const result = await boardTaskPage(viewer, { scope: 'all', includeDone: true, offset: 300 });
    expect(result).toEqual({ total: 342, limit: 100, items: [{ id: 21, boardId: 7, dueAt: null }] });
    const [sql, params] = query.mock.calls[0]!;
    expect(params).toEqual([1, null, true, [5], 81, 100, 300]);
    expect(sql).toContain('b.account_id=$1 AND b.archived_at IS NULL');
    expect(sql).toContain('c.id=l.column_id AND c.board_id=b.id');
    expect(sql).toContain("t.account_id=$1 AND t.key='task'");
    expect(sql).toContain('project_not_hidden(b.project_id, $4)');
    expect(sql).toContain('b.project_id IS NULL OR b.project_id IN');
    expect(sql.match(/record_acl_visible\(r.id, \$5\)/g)).toHaveLength(2);
    expect(sql.indexOf('ORDER BY r.id, l.is_primary DESC')).toBeGreaterThan(sql.lastIndexOf('record_acl_visible'));
    expect(sql).toContain('SELECT DISTINCT ON (r.id)');
    expect(sql).toContain('COUNT(*) OVER ()');
    expect(sql).toContain('LIMIT $6 OFFSET $7');
    for (const key of ['priority', 'severity', 'slaDeadlineAt', 'slaOutcome']) {
      expect(sql).toContain(`NOT fp.can_view AND fp.field_key = '${key}'`);
    }
  });

  it.each(['mine', 'all'] as const)('возвращает число доступных задач на пустой странице среза %s', async scope => {
    query.mockResolvedValueOnce(row([])).mockResolvedValueOnce(row([{ total: 300 }]));
    const result = await boardTaskPage(viewer, { scope, includeDone: false, offset: 300 });
    expect(result).toEqual({ total: 300, limit: 100, items: [] });
    const [pageSql, pageParams] = query.mock.calls[0]!;
    const [countSql, countParams] = query.mock.calls[1]!;
    expect(countSql).toContain('COUNT(DISTINCT r.id)');
    expect(countSql).not.toContain('OFFSET');
    expect(countParams).toEqual([1, scope === 'mine' ? 81 : null, false, [5], 81]);
    expect(countParams).toEqual(pageParams.slice(0, -2));
    const filter = pageSql.slice(pageSql.indexOf('FROM record_locations l'), pageSql.indexOf('ORDER BY r.id')).trim();
    expect(countSql).toContain(filter);
  });

  it.each([['created', 'r.author_id = $6'], ['watching', "task_executor.role = 'auditor'"]] as const)(
    'срез %s отбирает по роли человека, а не по исполнителю, и не повторяет показанное (#388)', async (scope, condition) => {
      await boardTaskPage(viewer, { scope, includeDone: false, offset: 0, exclude: [11, 12] });
      const [sql, params] = query.mock.calls[0]!;
      expect(params).toEqual([1, null, false, [5], 81, 81, [11, 12], 100, 0]);
      expect(sql).toContain(condition);
      expect(sql).toContain('NOT (r.id = ANY($7::bigint[]))');
      expect(sql).toContain('LIMIT $8 OFFSET $9');
    });

  it('задачи сотрудника показывает администратору и не показывает участнику (#388)', async () => {
    await expect(boardTaskPage(viewer, { scope: 'user', userId: 82, includeDone: false, offset: 0 })).rejects.toMatchObject({ status: 403 });
    query.mockResolvedValueOnce(row([{ id: 82 }]));
    await boardTaskPage({ ...viewer, role: 'admin' }, { scope: 'user', userId: 82, includeDone: false, offset: 0 });
    expect(query.mock.calls[1]![1].slice(0, 3)).toEqual([1, 82, false]);
  });

  it('не делает отдельный подсчёт для пустой первой страницы', async () => {
    expect(await boardTaskPage(viewer, { scope: 'all', includeDone: true, offset: 0 }))
      .toEqual({ total: 0, limit: 100, items: [] });
    expect(query).toHaveBeenCalledOnce();
  });

  it('внешний клиент не открывает общую выдачу, а личный список нельзя запросить за коллегу', async () => {
    await expect(boardTaskPage({ ...viewer, isStaff: false }, { scope: 'all', includeDone: false, offset: 0 }))
      .rejects.toMatchObject({ status: 403 });
    await expect(myCards(82, false, viewer)).rejects.toMatchObject({ status: 403 });
    expect(query).not.toHaveBeenCalled();
  });

  it('проверяет доску перед поиском кандидатов', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }]));
    projectAccess.mockRejectedValueOnce(notFound());
    await expect(boardCandidates(3, 'задача', viewer)).rejects.toMatchObject({ status: 404 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('запрещает создать доску в скрытом проекте до записи данных', async () => {
    projectAccess.mockRejectedValueOnce(notFound());
    await expect(createBoard({ name: 'Доска', projectId: 7 }, 81, viewer)).rejects.toMatchObject({ status: 404 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('проверяет новый проект при переносе доски', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(managedBy(81));
    projectAccess.mockResolvedValueOnce(undefined).mockRejectedValueOnce(notFound());
    await expect(updateBoard(3, { projectId: 8 }, viewer)).rejects.toMatchObject({ status: 404 });
    expect(projectAccess.mock.calls).toEqual([[7, viewer], [8, viewer]]);
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['member', null], ['member', 8], ['admin', null], ['admin', 8], ['owner', null], ['owner', 8],
  ] as const)('роль %s с доступом участника не выводит доску из закрытого проекта в %s', async (role, projectId) => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(managedBy(81))
      .mockResolvedValueOnce(row([{ projectId: 7 }]));
    projectVisibility.mockResolvedValueOnce({ mode: 'selected', userIds: [81], ownerId: 90, canManage: false });
    await expect(updateBoard(3, { projectId }, { ...viewer, role })).rejects.toMatchObject({ status: 403 });
    expect(projectVisibility).toHaveBeenCalledWith(7, { ...viewer, role });
    expect(transaction).not.toHaveBeenCalled();
  });

  // Доску без проекта видят все — выносит её туда только администратор (GitLab #133).
  it('администратор-создатель проекта выносит закрытую доску с сохранением приватного проекта задач', async () => {
    const admin: Viewer = { ...viewer, role: 'admin' };
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(managedBy(81))
      .mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(row([])) // доска — не релиз продукта
      .mockResolvedValueOnce(row([{ id: 3, name: 'Доска', kind: 'standard', position: 0, projectId: null }]))
      .mockResolvedValueOnce(row([]));
    projectVisibility.mockResolvedValueOnce({ mode: 'private', userIds: [], ownerId: 81, canManage: true });
    transactionQuery.mockResolvedValueOnce(row([])).mockResolvedValueOnce(row([])).mockResolvedValueOnce(row([{ id: 3 }]));
    await expect(updateBoard(3, { projectId: null }, admin)).resolves.toMatchObject({ id: 3, projectId: null });
    expect(transactionQuery.mock.calls[1]![0]).toContain('UPDATE records r SET project_id = b.project_id');
  });

  it('создатель проекта, не администратор, доску в «без проекта» не выносит — 403 до транзакции', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(managedBy(81))
      .mockResolvedValueOnce(row([{ projectId: 7 }]));
    projectVisibility.mockResolvedValueOnce({ mode: 'private', userIds: [], ownerId: 81, canManage: true });
    await expect(updateBoard(3, { projectId: null }, viewer)).rejects.toMatchObject({ status: 403 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('рядовой участник с доступом к доске её не настраивает — 403 до записи (GitLab #133)', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(managedBy(5));
    await expect(updateBoard(3, { name: 'Чужая' }, viewer)).rejects.toMatchObject({ status: 403 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('хозяин проекта настраивает чужую доску своего проекта', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(managedBy(5, 7, 81))
      .mockResolvedValueOnce(row([{ id: 3, name: 'Доска', kind: 'standard', position: 0, projectId: 7 }]))
      .mockResolvedValueOnce(row([]));
    transactionQuery.mockResolvedValueOnce(row([{ id: 3 }]));
    await expect(updateBoard(3, { name: 'Доска' }, viewer)).resolves.toMatchObject({ id: 3 });
  });

  it('доску без проекта рядовой участник не заводит — 403 до записи', async () => {
    await expect(createBoard({ name: 'Общая' }, 81, viewer)).rejects.toMatchObject({ status: 403 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('создатель доски может оставить её в том же закрытом проекте', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(managedBy(81))
      .mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(row([])) // доска — не релиз продукта
      .mockResolvedValueOnce(row([{ id: 3, name: 'Доска', kind: 'standard', position: 0, projectId: 7 }]))
      .mockResolvedValueOnce(row([]));
    transactionQuery.mockResolvedValueOnce(row([])).mockResolvedValueOnce(row([])).mockResolvedValueOnce(row([{ id: 3 }]));
    await expect(updateBoard(3, { projectId: 7 }, viewer)).resolves.toMatchObject({ id: 3, projectId: 7 });
    expect(projectVisibility).not.toHaveBeenCalled();
  });

  it('не раскрывает доску публичного подпроекта через закрытого предка', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(managedBy(81))
      .mockResolvedValueOnce(row([{ projectId: 7 }]));
    projectScopeChange.mockRejectedValueOnce(Object.assign(new Error('Только создатель'), { status: 403 }));
    await expect(updateBoard(3, { projectId: null }, viewer)).rejects.toMatchObject({ status: 403 });
    expect(projectScopeChange).toHaveBeenCalledWith(expect.objectContaining({ query }), 7, null, 81);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('быстрая карточка проверяет колонку до создания записи', async () => {
    query.mockResolvedValueOnce(row([{ boardId: 3 }])).mockResolvedValueOnce(row([{ projectId: 7 }]));
    projectAccess.mockRejectedValueOnce(notFound());
    await expect(createCardInColumn({ columnId: 30, title: 'Задача' }, 81, viewer)).rejects.toMatchObject({ status: 404 });
    expect(createRecord).not.toHaveBeenCalled();
  });

  it('перенос проверяет исходную приватную доску до транзакции', async () => {
    query.mockResolvedValueOnce(row([{ boardId: 4, statusKey: null, projectId: null }]))
      .mockResolvedValueOnce(row([{ projectId: null }]))
      .mockResolvedValueOnce(row([{ closedAt: null }]))
      .mockResolvedValueOnce(row([{ projectId: 7 }]));
    projectAccess.mockRejectedValueOnce(notFound());
    await expect(moveRecord(9, 40, 81, undefined, 3, viewer)).rejects.toMatchObject({ status: 404 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('массовая архивация проверяет весь список до первой записи', async () => {
    query.mockResolvedValueOnce(row([{ projectId: null }])).mockResolvedValueOnce(managedBy(81, null, null))
      .mockResolvedValueOnce(row([{ projectId: 7 }]));
    projectAccess.mockRejectedValueOnce(notFound());
    await expect(archiveBoards([3, 4], 81, viewer)).rejects.toMatchObject({ status: 404 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('архивацию чужой доски рядовым участником отвергает до записи (GitLab #133)', async () => {
    query.mockResolvedValueOnce(row([{ projectId: null }])).mockResolvedValueOnce(managedBy(5, null, null));
    await expect(archiveBoards([3], 81, viewer)).rejects.toMatchObject({ status: 403 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('снятие с доски закрытого проекта оставляет задаче проект — в той же транзакции и с записью в ленту', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(row([{ closedAt: null }]));
    transactionQuery.mockResolvedValueOnce(row([]))
      .mockResolvedValueOnce(row([{ removed: 1, wasPrimary: true, keptProjectId: 7, keptProjectTitle: 'Проектный офис', boardName: 'Доска' }]))
      .mockResolvedValue(row([{ id: 1 }]));
    await expect(removeCard(3, 9, 81, viewer)).resolves.toEqual({
      removed: true, keptProject: { id: 7, title: 'Проектный офис' },
    });
    const detach = String(transactionQuery.mock.calls[1]![0]);
    expect(detach).toContain('UPDATE records r SET project_id = loc.project_id');
    expect(detach).toContain('DELETE FROM record_locations');
    // Проект оставляем только закрытый: публичный задаче не навязываем (жучок №158).
    expect(detach).toContain('NOT (project_acl_visible(loc.project_id, NULL))');
    const feed = transactionQuery.mock.calls.find(([sql]) => String(sql).includes("'field_change'"));
    expect(JSON.parse(String(feed![1]![2]))).toMatchObject({
      changes: [{ key: 'projectId', label: 'Проект', old: null, new: 'Проектный офис' }],
    });
  });

  it('снятие с доски публичного проекта проект не меняет и в ленту поле не пишет', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(row([{ closedAt: null }]));
    transactionQuery.mockResolvedValueOnce(row([]))
      .mockResolvedValueOnce(row([{ removed: 1, wasPrimary: true, keptProjectId: null, keptProjectTitle: null, boardName: 'Доска' }]));
    await expect(removeCard(3, 9, 81, viewer)).resolves.toEqual({ removed: true, keptProject: null });
    expect(transactionQuery.mock.calls.some(([sql]) => String(sql).includes("'field_change'"))).toBe(false);
  });

  it('карточки на доске не было — ничего не снято, в ленту ничего', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(row([{ closedAt: null }]));
    transactionQuery.mockResolvedValueOnce(row([]))
      .mockResolvedValueOnce(row([{ removed: 0, wasPrimary: false, keptProjectId: null }]));
    await expect(removeCard(3, 9, 81, viewer)).resolves.toEqual({ removed: false, keptProject: null });
    expect(transactionQuery).toHaveBeenCalledTimes(2);
  });

  it('не снимает приватную связь у задачи, чей явный проект отличается', async () => {
    query.mockResolvedValueOnce(row([{ projectId: 7 }])).mockResolvedValueOnce(row([{ closedAt: null }]));
    transactionQuery.mockResolvedValueOnce(row([{ id: 9 }]));
    await expect(removeCard(3, 9, 81, viewer)).rejects.toMatchObject({ status: 400 });
    expect(transactionQuery).toHaveBeenCalledTimes(1);
  });
});

describe('аналитика считает только доступные проекты и задачи', () => {
  // «Просрочено» — срок раньше начала сегодняшнего дня в поясе организации
  // (overdue.ts): 18.10.2026 13:00 по Москве → граница 17.10 21:00 UTC.
  const NOW = new Date('2026-10-18T10:00:00.000Z');
  const DAY_START = '2026-10-17T21:00:00.000Z';
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it('фильтрует задачи до агрегации, включая владельца аккаунта', async () => {
    await projectRows(4, { ...viewer, role: 'owner' });
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain("ot.key = 'task' AND r.deleted_at IS NULL AND record_acl_visible(r.id, $5)");
    // Закрытые проекты — готовым списком (readScopeOf), а не обходом.
    expect(sql).toContain('project_not_hidden(p.id, $3)');
    expect(sql).toContain('WHERE p.deleted_at IS NULL');
    // Граница просрочки — последним параметром, ничего не сдвигая (жучок №150).
    expect(sql).toContain('due_at < $6');
    expect(params).toEqual([1, 4, [5], 81, 81, DAY_START]);
    expect(readScope).toHaveBeenCalledWith({ ...viewer, role: 'owner' }, expect.any(Array), { hiddenIds: [5] });
  });

  it('не читает агрегаты скрытого проекта', async () => {
    await expect(projectDetail(7, 4, viewer)).resolves.toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]![0]).toContain('record_acl_visible(r.id, $3)');
  });

  it('фильтрует задачи в каждой из трёх детализаций, не сдвигая параметры недели', async () => {
    query.mockResolvedValueOnce(row([{ id: 7, title: 'Проект' }]));
    await projectDetail(7, 4, viewer);
    expect(query.mock.calls[1]![0]).toContain('record_acl_visible(r.id, $3)');
    expect(query.mock.calls[1]![0]).toContain('due_at < $4');
    expect(query.mock.calls[1]![1]).toEqual([1, 7, 81, DAY_START]);
    expect(query.mock.calls[2]![0]).toContain('record_acl_visible(r.id, $4)');
    expect(query.mock.calls[2]![1]).toEqual([1, 7, 4, 81]);
    expect(query.mock.calls[3]![0]).toContain('record_acl_visible(r.id, $3)');
    expect(query.mock.calls[3]![1]).toEqual([1, 7, 81]);
    const [repos, repoParams] = query.mock.calls[4]!;
    expect(repos).toContain('record_acl_visible(r.id, $3)');
    expect(repos).toContain('SELECT record_id FROM task_project WHERE project_id = $2');
    expect(repos).toContain('g.account_id = $1');
    expect(repos).not.toContain('secret');
    expect(repoParams).toEqual([1, 7, 81]);
    const [members, memberParams] = query.mock.calls[5]!;
    expect(members).toContain('u.account_id = $1');
    expect(members).toContain('ra.record_id = $2');
    expect(memberParams).toEqual([1, 7]);
  });
});
