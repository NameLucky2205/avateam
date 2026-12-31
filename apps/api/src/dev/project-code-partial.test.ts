// Частичное сохранение настроек проекта в saveProjectCode (#756):
// сохранение описания/заказчика не перезаписывает тип, ключ задач, родителя, режим кода и репозитории.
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

beforeEach(() => {
  vi.resetAllMocks();
  mocks.accountId.mockResolvedValue(1);
  mocks.visibleProjects.mockResolvedValue(new Set());
  mocks.visibleCounterparties.mockResolvedValue(new Map());
  mocks.visibleProducts.mockResolvedValue(new Map());
  mocks.productGaps.mockResolvedValue([]);
  mocks.canAccessProject.mockResolvedValue(true);
  mocks.query.mockResolvedValue(rows([]));
  mocks.txQuery.mockResolvedValue(rows([]));
});

describe('saveProjectCode (#756): частичное обновление без отката соседних блоков', () => {
  it('сохранение только summary/customer не перезаписывает kind, taskKey, parentId, codeMode, externalUrl и project_repos', async () => {
    mocks.txQuery
      .mockResolvedValueOnce(rows([{ counterparty_id: null }])) // SELECT project FOR UPDATE
      .mockResolvedValueOnce(rows([{ root: false, parent: '5', codeMode: 'gitlab' }])) // SELECT was
      .mockResolvedValueOnce(rows([])); // INSERT ... ON CONFLICT DO UPDATE
    mocks.query
      .mockResolvedValueOnce(rows([{
        is_product_root: false, project_kind: 'external', task_key: 'QTB', parent_project_id: 5,
        code_mode: 'gitlab', external_url: '', summary: 'Новое описание', customer_name: 'ООО Ромашка',
        logo_hash: null, counterparty_id: null,
      }]))
      .mockResolvedValueOnce(rows([{ id: 1, title: 'repo', base_url: 'https://git.test', project_path: 'a/b' }]));
    mocks.visibleProjects.mockResolvedValue(new Set([5]));

    const saved = await saveProjectCode(7, { summary: 'Новое описание', customer: 'ООО Ромашка' }, viewer);
    expect(saved).toMatchObject({
      kind: 'external', taskKey: 'QTB', parentId: 5, codeMode: 'gitlab', summary: 'Новое описание', customer: 'ООО Ромашка',
    });

    const upsert = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO project_code'));
    expect(upsert).toBeDefined();
    // Флаги обновления: setKey ($8), setParent ($10), setKind ($15), setCodeMode ($16), updateExternalUrl ($17) — все false.
    const params = upsert![1] as unknown[];
    expect(params[7]).toBe(false); // setKey
    expect(params[9]).toBe(false); // setParent
    expect(params[11]).toBe('Новое описание');
    expect(params[12]).toBe('ООО Ромашка');
    expect(params[14]).toBe(false); // setKind
    expect(params[15]).toBe(false); // setCodeMode
    expect(params[16]).toBe(false); // updateExternalUrl

    // Репозитории проекта не трогаются.
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('DELETE FROM project_repos'))).toBe(false);
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO project_repos'))).toBe(false);
  });

  it('сохранение блока about (kind, taskKey, parentId) не сбрасывает codeMode, externalUrl и project_repos', async () => {
    mocks.txQuery
      .mockResolvedValueOnce(rows([{ counterparty_id: null }])) // SELECT project FOR UPDATE
      .mockResolvedValueOnce(rows([{ root: false, parent: null, codeMode: 'gitlab' }])) // SELECT was
      .mockResolvedValueOnce(rows([{ '?column?': 1 }])) // parent exists
      .mockResolvedValueOnce(rows([])) // loop check
      .mockResolvedValueOnce(rows([])) // project_task_keys check
      .mockResolvedValueOnce(rows([])) // INSERT project_task_keys
      .mockResolvedValueOnce(rows([])); // INSERT project_code
    mocks.query
      .mockResolvedValueOnce(rows([])) // hasHiddenParent
      .mockResolvedValueOnce(rows([{ project_kind: 'external', task_key: 'QTB', parent_project_id: 5, code_mode: 'gitlab' }]))
      .mockResolvedValueOnce(rows([]));
    mocks.visibleProjects.mockResolvedValue(new Set([5]));

    await saveProjectCode(7, { kind: 'external', isProduct: false, taskKey: 'QTB', parentId: 5 }, viewer);

    const upsert = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO project_code'));
    const params = upsert![1] as unknown[];
    expect(params[7]).toBe(true); // setKey
    expect(params[9]).toBe(true); // setParent
    expect(params[14]).toBe(true); // setKind
    expect(params[15]).toBe(false); // setCodeMode
    expect(params[16]).toBe(false); // updateExternalUrl
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('DELETE FROM project_repos'))).toBe(false);
  });

  it('сохранение блока code (codeMode, externalUrl, repoIds) обновляет репозитории, не трогая kind, taskKey и parentId', async () => {
    mocks.txQuery
      .mockResolvedValueOnce(rows([{ counterparty_id: null }])) // SELECT project FOR UPDATE
      .mockResolvedValueOnce(rows([{ root: false, parent: '5', codeMode: null }])) // SELECT was
      .mockResolvedValueOnce(rows([{ id: 2 }])) // SELECT git_repos
      .mockResolvedValueOnce(rows([])) // INSERT project_code
      .mockResolvedValueOnce(rows([])) // DELETE project_repos
      .mockResolvedValueOnce(rows([])); // INSERT project_repos
    mocks.query
      .mockResolvedValueOnce(rows([{ project_kind: 'external', task_key: 'QTB', parent_project_id: 5, code_mode: 'gitlab' }]))
      .mockResolvedValueOnce(rows([{ id: 2, title: 'App', base_url: 'https://git.test', project_path: 't/app' }]));

    await saveProjectCode(7, { codeMode: 'gitlab', externalUrl: '', repoIds: [2] }, viewer);

    const upsert = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO project_code'));
    const params = upsert![1] as unknown[];
    expect(params[7]).toBe(false); // setKey
    expect(params[9]).toBe(false); // setParent
    expect(params[14]).toBe(false); // setKind
    expect(params[15]).toBe(true); // setCodeMode
    expect(params[16]).toBe(true); // updateExternalUrl
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('DELETE FROM project_repos'))).toBe(true);
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO project_repos'))).toBe(true);
  });

  it('перевод codeMode в none без repoIds очищает project_repos, а repoIds при сохранённом code_mode=none отклоняется', async () => {
    mocks.txQuery
      .mockResolvedValueOnce(rows([{ counterparty_id: null }]))
      .mockResolvedValueOnce(rows([{ root: false, parent: null, codeMode: 'gitlab' }]))
      .mockResolvedValueOnce(rows([])) // INSERT project_code
      .mockResolvedValueOnce(rows([])); // DELETE project_repos
    mocks.query.mockResolvedValueOnce(rows([{ code_mode: 'none' }])).mockResolvedValueOnce(rows([]));

    await saveProjectCode(7, { codeMode: 'none' }, viewer);
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('DELETE FROM project_repos'))).toBe(true);

    mocks.txQuery.mockReset();
    mocks.txQuery
      .mockResolvedValueOnce(rows([{ counterparty_id: null }]))
      .mockResolvedValueOnce(rows([{ root: false, parent: null, codeMode: 'none' }]));

    await expect(saveProjectCode(7, { repoIds: [2] }, viewer)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('без кода'),
    });
  });

  it('частичный запрос { isProductRoot: true } при скрытом родителе не раскрывает наличие родителя', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ parent: '99' }])); // hasHiddenParent
    mocks.visibleProjects.mockResolvedValueOnce(new Set());
    mocks.txQuery
      .mockResolvedValueOnce(rows([{ counterparty_id: null }]))
      .mockResolvedValueOnce(rows([{ root: false, parent: '99', codeMode: 'gitlab' }]));

    await expect(saveProjectCode(7, { isProductRoot: true }, viewer)).rejects.toMatchObject({
      status: 400,
      message: 'Отметить этот проект продуктом у вас не получится — обратитесь к администратору',
    });
  });
});
