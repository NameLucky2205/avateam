// Модульные тесты проверки доступа к родительскому проекту в saveProjectCode (#734).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  visibleProjects: vi.fn(),
  visibleCounterparties: vi.fn(),
  visibleProducts: vi.fn(),
  productGaps: vi.fn(),
  canAccessProject: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  runWithAccount: async <T>(_acc: number, fn: () => Promise<T>): Promise<T> => fn(),
  tx: async <T>(fn: (c: { query: typeof mocks.txQuery }) => Promise<T>): Promise<T> => fn({ query: mocks.txQuery }),
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('./visible-projects.js', () => ({
  visibleProjectsAmong: mocks.visibleProjects,
  visibleCounterpartyTitles: mocks.visibleCounterparties,
}));
vi.mock('./products.js', () => ({
  openReleaseCount: vi.fn().mockResolvedValue(0),
  productGaps: mocks.productGaps,
  visibleProductsOf: mocks.visibleProducts,
}));
vi.mock('./project-access.js', () => ({
  canAccessProject: mocks.canAccessProject,
}));

import { saveProjectCode } from './project-code.js';

const viewer: Viewer = { userId: 10, role: 'member', isStaff: true };
const rows = (data: unknown[]) => ({ rows: data, rowCount: data.length });

describe('saveProjectCode (#734): доступ к родительскому проекту независимо от типа parentId', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.visibleProjects.mockResolvedValue(new Set());
    mocks.visibleCounterparties.mockResolvedValue(new Map());
    mocks.visibleProducts.mockResolvedValue(new Map());
    mocks.productGaps.mockResolvedValue([]);
    mocks.query.mockResolvedValue(rows([]));
    mocks.txQuery.mockResolvedValue(rows([]));
  });

  it.each([99, '99', ' 99 '])('отклоняет закрытый родительский проект при parentId = %j и не сохраняет project_code', async (parentId) => {
    mocks.canAccessProject.mockResolvedValueOnce(false);
    mocks.txQuery
      .mockResolvedValueOnce(rows([{ counterparty_id: null }])) // SELECT project FOR UPDATE
      .mockResolvedValueOnce(rows([])) // SELECT was project_code
      .mockResolvedValueOnce(rows([{ '?column?': 1 }])); // SELECT parent exists

    await expect(saveProjectCode(10, { kind: null, codeMode: null, repoIds: [], parentId }, viewer))
      .rejects.toMatchObject({ status: 400, message: 'Родительский проект не найден' });

    expect(mocks.canAccessProject).toHaveBeenCalledWith(99, viewer, expect.anything());
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO project_code'))).toBe(false);
  });

  it('разрешает вложить проект в видимый родительский проект при строковом parentId', async () => {
    mocks.canAccessProject.mockResolvedValueOnce(true);
    mocks.visibleProjects.mockResolvedValue(new Set([20]));
    mocks.txQuery
      .mockResolvedValueOnce(rows([{ counterparty_id: null }])) // SELECT project FOR UPDATE
      .mockResolvedValueOnce(rows([])) // SELECT was project_code
      .mockResolvedValueOnce(rows([{ '?column?': 1 }])) // SELECT parent exists
      .mockResolvedValueOnce(rows([])) // loop check
      .mockResolvedValueOnce(rows([])) // INSERT project_code
      .mockResolvedValueOnce(rows([])); // DELETE project_repos
    mocks.query
      .mockResolvedValueOnce(rows([])) // hasHiddenParent
      .mockResolvedValueOnce(rows([{ parent_project_id: 20 }])) // getProjectCode head
      .mockResolvedValueOnce(rows([])); // getProjectCode repos

    const saved = await saveProjectCode(10, { kind: null, codeMode: null, repoIds: [], parentId: '20' }, viewer);
    expect(saved.parentId).toBe(20);
    expect(mocks.canAccessProject).toHaveBeenCalledWith(20, viewer, expect.anything());
  });

  it('не позволяет подменить скрытого родителя проекта другим видимым parentId', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ parent: 77 }])); // hasHiddenParent sees parent 77
    mocks.visibleProjects.mockResolvedValueOnce(new Set()); // 77 is NOT visible to viewer

    await expect(saveProjectCode(10, { kind: null, codeMode: null, repoIds: [], parentId: 20 }, viewer))
      .rejects.toMatchObject({ status: 400 });
    expect(mocks.txQuery).not.toHaveBeenCalled();
  });
});
