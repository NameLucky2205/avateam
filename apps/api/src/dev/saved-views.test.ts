import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  recordReadScopeSql: vi.fn(),
  assertProjectAccess: vi.fn(),
  canAccessProject: vi.fn(),
  readScopeOf: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  visibleProjectTitles: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../records.js', () => ({ recordReadScopeSql: mocks.recordReadScopeSql }));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
  canAccessProject: mocks.canAccessProject,
  readScopeOf: mocks.readScopeOf,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: ReadonlyMap<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));
vi.mock('./visible-projects.js', () => ({ visibleProjectTitles: mocks.visibleProjectTitles }));

import {
  archiveDevSavedView,
  createDevSavedView,
  getDevSavedView,
  listDevSavedViews,
  listDevSavedViewTasks,
  normalizeDevSavedViewFilters,
  unarchiveDevSavedView,
  updateDevSavedView,
} from './saved-views.js';

const alice = { userId: 10, role: 'member' as const, isStaff: true };
const bob = { userId: 20, role: 'member' as const, isStaff: true };
const admin = { userId: 1, role: 'admin' as const, isStaff: true };
const external = { userId: 99, role: 'member' as const, isStaff: false };

function rawView(over: Record<string, unknown> = {}) {
  return {
    id: '42',
    projectId: '100',
    ownerId: '10',
    ownerName: 'Алиса',
    name: 'Критичные баги API',
    visibility: 'private',
    filters: { severity: 'P0', component: 'api', overdue: true },
    groupBy: 'list',
    sortBy: 'due',
    archivedAt: null,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    ...over,
  };
}

describe('dev/saved-views (#415)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.assertProjectAccess.mockResolvedValue(undefined);
    mocks.canAccessProject.mockResolvedValue(true);
    mocks.readScopeOf.mockResolvedValue({ hiddenIds: [] });
    mocks.recordReadScopeSql.mockReturnValue('AND /* rbac */ TRUE');
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[501, 'ERP']]));
    mocks.visibleProjectTitles.mockResolvedValue(new Map([[100, 'Team ERP']]));
  });

  it('нормализует фильтры, очищая некорректные и лишние поля', () => {
    const clean = normalizeDevSavedViewFilters({
      assigneeIds: [5, 5, -2, 'bad'],
      blocker: 'blocked',
      severity: 'p1',
      component: 'API',
      overdue: true,
      hasWaitingTickets: true,
      search: '  сбой оплаты  ',
      __proto__: { evil: true },
    });
    expect(clean).toEqual({
      assigneeId: 5,
      assigneeIds: [5],
      blocker: 'blocked',
      severity: 'P1',
      component: 'api',
      overdue: true,
      hasWaitingTickets: true,
      search: 'сбой оплаты',
    });
  });

  it('#599: сохраняет discipline: none при нормализации и строит корректный SQL для «Без направления»', async () => {
    expect(normalizeDevSavedViewFilters({ discipline: 'none' })).toEqual({ discipline: 'none' });
    expect(normalizeDevSavedViewFilters({ discipline: ' NONE ' })).toEqual({ discipline: 'none' });
    expect(normalizeDevSavedViewFilters({ discipline: 'Frontend' })).toEqual({ discipline: 'frontend' });
    expect(normalizeDevSavedViewFilters({ discipline: 'invalid' })).toEqual({});

    mocks.query
      .mockResolvedValueOnce({ rows: [rawView({ id: '9', ownerId: '10', filters: { discipline: 'none' } })] })
      .mockResolvedValueOnce({ rows: [] });

    await listDevSavedViewTasks(9, alice);
    const [sql, params] = mocks.query.mock.calls[1]!;
    expect(String(sql)).toContain("NOT (lower(btrim(COALESCE(r.data->>'discipline', ''))) = ANY(");
    expect(params).toContainEqual(expect.arrayContaining(['frontend', 'backend', 'qa']));
  });

  it('не пускает внешних пользователей (HTTP 403)', async () => {
    await expect(listDevSavedViews(external)).rejects.toMatchObject({ status: 403 });
    await expect(createDevSavedView({ name: 'Мой вид' }, external)).rejects.toMatchObject({ status: 403 });
  });

  it('listDevSavedViews отдаёт только свои личные и общие виды доступных проектов', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [
        rawView({ id: '1', ownerId: '10', visibility: 'private', projectId: '100', name: 'Мой личный' }),
        rawView({ id: '2', ownerId: '20', visibility: 'private', projectId: '100', name: 'Чужой личный' }),
        rawView({ id: '3', ownerId: '20', visibility: 'project', projectId: '100', name: 'Общий проекта 100' }),
        rawView({ id: '4', ownerId: '20', visibility: 'project', projectId: '200', name: 'Скрытый проект 200' }),
      ],
    });
    mocks.visibleProjectTitles.mockResolvedValueOnce(new Map([[100, 'Team ERP']]));

    const res = await listDevSavedViews(alice);
    expect(res.items.map((v) => v.id)).toEqual([1, 3]);
    expect(res.items[0]).toMatchObject({ name: 'Мой личный', canEdit: true, canShare: true });
    expect(res.items[1]).toMatchObject({ name: 'Общий проекта 100', canEdit: false, canShare: false });
  });

  it('getDevSavedView скрывает чужой личный вид и вид закрытого проекта (HTTP 404)', async () => {
    // Чужой личный вид
    mocks.query.mockResolvedValueOnce({ rows: [rawView({ id: '1', ownerId: '10', visibility: 'private' })] });
    await expect(getDevSavedView(1, bob)).rejects.toMatchObject({ status: 404 });

    // Проектный вид недоступного проекта
    mocks.query.mockResolvedValueOnce({ rows: [rawView({ id: '3', ownerId: '10', visibility: 'project', projectId: '200' })] });
    mocks.canAccessProject.mockResolvedValueOnce(false);
    await expect(getDevSavedView(3, bob)).rejects.toMatchObject({ status: 404 });

    // Проектный вид доступного проекта открывается по общей ссылке
    mocks.query.mockResolvedValueOnce({ rows: [rawView({ id: '3', ownerId: '10', visibility: 'project', projectId: '100' })] });
    mocks.canAccessProject.mockResolvedValueOnce(true);
    const view = await getDevSavedView(3, bob);
    expect(view.id).toBe(3);
    expect(view.canEdit).toBe(false);
  });

  it('listDevSavedViewTasks всегда применяет RBAC смотрящего (recordReadScopeSql + readScopeOf)', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [rawView({ id: '3', ownerId: '10', visibility: 'project', projectId: '100' })] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: '501',
            title: 'Видимая задача',
            projectId: '100',
            statusKey: 'in_progress',
            statusName: 'В работе',
            closed: false,
            severity: 'P0',
            component: 'api',
            assigneeNames: ['Боб'],
            dueAt: null,
            updatedAt: '2026-12-15T12:00:00.000Z',
            total: '1',
          },
        ],
      });
    mocks.readScopeOf.mockResolvedValueOnce({ hiddenIds: [777], memberProjectIds: [100] });
    mocks.recordReadScopeSql.mockReturnValueOnce('AND r.id <> 777');

    const res = await listDevSavedViewTasks(3, bob);
    expect(mocks.readScopeOf).toHaveBeenCalledWith(bob);
    expect(mocks.recordReadScopeSql).toHaveBeenCalledWith(bob, expect.any(Array), { hiddenIds: [777], memberProjectIds: [100] });
    expect(String(mocks.query.mock.calls[1]![0])).toContain('AND r.id <> 777');
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.key).toBe('ERP-501');
  });

  it('createDevSavedView отклоняет общий вид без проекта и создаёт валидный вид', async () => {
    await expect(
      createDevSavedView({ name: 'Общий без проекта', visibility: 'project', projectId: null }, alice),
    ).rejects.toMatchObject({ status: 400 });

    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '42' }] })
      .mockResolvedValueOnce({ rows: [rawView({ id: '42', visibility: 'project' })] });

    const created = await createDevSavedView({
      projectId: 100,
      name: 'Критичные баги API',
      visibility: 'project',
      filters: { severity: 'P0', component: 'api' },
      groupBy: 'list',
      sortBy: 'due',
    }, alice);
    expect(created.id).toBe(42);
    expect(created.visibility).toBe('project');
    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(100, alice);
  });

  it('updateDevSavedView, archiveDevSavedView и unarchiveDevSavedView проверяют права', async () => {
    // Чужой участник не может править проектный вид
    mocks.query.mockResolvedValueOnce({ rows: [rawView({ id: '3', ownerId: '10', visibility: 'project' })] });
    await expect(updateDevSavedView(3, { name: 'Хак' }, bob)).rejects.toMatchObject({ status: 403 });

    // Администратор может переименовать проектный вид
    mocks.query
      .mockResolvedValueOnce({ rows: [rawView({ id: '3', ownerId: '10', visibility: 'project' })] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rows: [rawView({ id: '3', ownerId: '10', visibility: 'project', name: 'Обновлённый вид' })] });
    const renamed = await updateDevSavedView(3, { name: 'Обновлённый вид' }, admin);
    expect(renamed.name).toBe('Обновлённый вид');

    // Автор архивирует и разархивирует вид
    mocks.query
      .mockResolvedValueOnce({ rows: [rawView({ id: '42', ownerId: '10' })] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rows: [rawView({ id: '42', ownerId: '10', archivedAt: '2026-12-15T15:00:00.000Z' })] });
    const archived = await archiveDevSavedView(42, alice);
    expect(archived.archivedAt).toBe('2026-12-15T15:00:00.000Z');

    mocks.query
      .mockResolvedValueOnce({ rows: [rawView({ id: '42', ownerId: '10', archivedAt: '2026-12-15T15:00:00.000Z' })] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rows: [rawView({ id: '42', ownerId: '10', archivedAt: null })] });
    const restored = await unarchiveDevSavedView(42, alice);
    expect(restored.archivedAt).toBeNull();
  });
});
