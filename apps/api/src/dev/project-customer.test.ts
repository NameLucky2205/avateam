// Заказчик проекта как связь с контрагентом (GitLab #372): видимость, сохранение и защита скрытой связи.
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
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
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

import { getProjectCode, projectCodeFlags, saveProjectCode } from './project-code.js';

const viewer: Viewer = { userId: 10, role: 'member', isStaff: true };
const rows = (data: unknown[]) => ({ rows: data, rowCount: data.length });
const HASH = 'a'.repeat(64);

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.accountId.mockResolvedValue(1);
  mocks.visibleProjects.mockResolvedValue(new Set());
  mocks.visibleCounterparties.mockResolvedValue(new Map());
  mocks.visibleProducts.mockResolvedValue(new Map());
  mocks.productGaps.mockResolvedValue([]);
  mocks.query.mockResolvedValue(rows([]));
  mocks.txQuery.mockResolvedValue(rows([]));
});

describe('заказчик проекта как связь и логотип в флагах (#372)', () => {
  it('getProjectCode возвращает видимого контрагента и скрывает закрытого', async () => {
    mocks.query
      .mockResolvedValueOnce(rows([{
        is_product_root: false, project_kind: 'external', task_key: 'EX', parent_project_id: null,
        code_mode: 'none', external_url: '', summary: 'Пилот', customer_name: '', logo_hash: HASH, counterparty_id: 42,
      }]))
      .mockResolvedValueOnce(rows([]));
    mocks.visibleCounterparties.mockResolvedValueOnce(new Map([[42, 'ООО Ромашка']]));

    const visible = await getProjectCode(7, viewer);
    expect(visible.customerRecord).toEqual({ id: 42, title: 'ООО Ромашка' });
    expect(visible.logoUrl).toBe(`/api/projects/7/logo?v=${HASH}`);

    mocks.query
      .mockResolvedValueOnce(rows([{
        is_product_root: false, project_kind: 'external', task_key: null, parent_project_id: null,
        code_mode: null, external_url: null, summary: null, customer_name: null, logo_hash: null, counterparty_id: 99,
      }]))
      .mockResolvedValueOnce(rows([]));
    mocks.visibleCounterparties.mockResolvedValueOnce(new Map());

    const hidden = await getProjectCode(7, viewer);
    expect(hidden.customerRecord).toBeNull();
    expect(JSON.stringify(hidden)).not.toContain('99');
  });

  it('projectCodeFlags отдаёт logoUrl вместе с остальными флагами', async () => {
    mocks.query.mockResolvedValueOnce(rows([
      { project_id: 7, is_product_root: false, project_kind: 'external', code_mode: 'gitlab', task_key: 'EX', parent_project_id: null, logo_hash: HASH },
      { project_id: 8, is_product_root: true, project_kind: 'internal', code_mode: 'none', task_key: null, parent_project_id: null, logo_hash: null },
    ]));
    const flags = await projectCodeFlags();
    expect(flags.get(7)?.logoUrl).toBe(`/api/projects/7/logo?v=${HASH}`);
    expect(flags.get(8)?.logoUrl).toBeNull();
  });

  it('saveProjectCode привязывает видимого контрагента и пишет аудит; скрытый и self-link отклоняются', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ raw: null, active: null }]));
    await expect(saveProjectCode(7, { customerId: 7 }, viewer)).rejects.toMatchObject({ status: 400 });
    mocks.query.mockResolvedValueOnce(rows([{ raw: null, active: null }]));
    await expect(saveProjectCode(7, { customerId: 500 }, viewer)).rejects.toMatchObject({ status: 400, message: 'Контрагент не найден' });
    expect(mocks.txQuery).not.toHaveBeenCalled();

    mocks.visibleCounterparties.mockResolvedValue(new Map([[42, 'ООО Ромашка']]));
    mocks.query
      .mockResolvedValueOnce(rows([{ raw: null, active: null }])) // currentCounterpartyState
      .mockResolvedValueOnce(rows([{ counterparty_id: 42, project_kind: 'external', customer_name: '' }]))
      .mockResolvedValueOnce(rows([]));
    mocks.txQuery
      .mockResolvedValueOnce(rows([{ counterparty_id: null }])) // SELECT project FOR UPDATE
      .mockResolvedValueOnce(rows([{ '?column?': 1 }])) // SELECT counterparty exists
      .mockResolvedValueOnce(rows([])) // SELECT was project_code
      .mockResolvedValueOnce(rows([])) // INSERT project_code
      .mockResolvedValueOnce(rows([])) // UPDATE records SET counterparty_id
      .mockResolvedValueOnce(rows([])) // INSERT record_actions
      .mockResolvedValueOnce(rows([])); // DELETE project_repos

    const saved = await saveProjectCode(7, { kind: 'external', customerId: 42, customer: '' }, viewer);
    expect(saved.customerRecord).toEqual({ id: 42, title: 'ООО Ромашка' });
    const updateCall = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('UPDATE records SET counterparty_id'));
    expect(updateCall?.[1]).toEqual([7, 1, 42]);
    const auditCall = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO record_actions'));
    expect(JSON.parse(String(auditCall?.[1]?.[2]))).toEqual({
      changes: [{ key: 'counterpartyId', label: 'Контрагент', old: null, new: 42 }],
    });
  });

  it('saveProjectCode защищает скрытого контрагента от снятия, перезаписи и гонки TOCTOU', async () => {
    // 1) customerId: null не снимает скрытого от пользователя контрагента.
    mocks.query
      .mockResolvedValueOnce(rows([{ raw: '99', active: '99' }])) // currentCounterpartyState
      .mockResolvedValueOnce(rows([{ counterparty_id: 99, summary: 'Новое' }])) // getProjectCode head
      .mockResolvedValueOnce(rows([])); // getProjectCode repos
    mocks.visibleCounterparties.mockResolvedValue(new Map());
    mocks.txQuery
      .mockResolvedValueOnce(rows([{ counterparty_id: 99 }])) // SELECT project FOR UPDATE
      .mockResolvedValueOnce(rows([])) // SELECT was
      .mockResolvedValueOnce(rows([])) // INSERT project_code
      .mockResolvedValueOnce(rows([])); // DELETE project_repos

    const saved = await saveProjectCode(7, { customerId: null, summary: 'Новое' }, viewer);
    expect(saved.customerRecord).toBeNull();
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('UPDATE records SET counterparty_id'))).toBe(false);

    // 2) Попытка перезаписать скрытого контрагента на видимого отклоняется без UPDATE и без утечки id в record_actions.
    mocks.txQuery.mockReset();
    mocks.query.mockResolvedValueOnce(rows([{ raw: '99', active: '99' }]));
    mocks.visibleCounterparties.mockResolvedValueOnce(new Map());
    await expect(saveProjectCode(7, { customerId: 42 }, viewer)).rejects.toMatchObject({ status: 400 });
    expect(mocks.txQuery).not.toHaveBeenCalled();

    // 3) Гонка: между проверкой и FOR UPDATE другой запрос привязал скрытого контрагента → 409.
    mocks.txQuery.mockReset();
    mocks.query.mockResolvedValueOnce(rows([{ raw: null, active: null }]));
    mocks.txQuery.mockResolvedValueOnce(rows([{ counterparty_id: 99 }]));
    await expect(saveProjectCode(7, { customerId: null }, viewer)).rejects.toMatchObject({ status: 409 });
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('UPDATE records SET counterparty_id'))).toBe(false);
  });
});
