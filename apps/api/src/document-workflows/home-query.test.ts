import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  workflowHomeExportSchema, workflowHomeLinkTargetsSchema, workflowHomeNeighborsSchema, workflowHomeQuerySchema,
  type WorkflowHomeCase,
} from '@avateam/shared';
import type { WorkflowHomeSnapshot } from './home.js';

const mocks = vi.hoisted(() => ({ snapshot: vi.fn() }));
vi.mock('./home.js', () => ({ workflowHomeSnapshot: mocks.snapshot }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
import {
  exportWorkflowHome, queryWorkflowHome, workflowHomeCaseNeighbors, workflowHomeLinkTargets, workflowHomeRevision,
} from './home-query.js';

const viewer = { userId: 7, role: 'owner' as const, isStaff: true };
function contract(id: number, title: string): WorkflowHomeCase {
  return { id, title, kind: 'contract', stage: 'new', stageName: 'Новый', stageColor: '#000', stageActive: true,
    partyId: 9, assignees: [], amount: id * 10, amountFromField: false, currency: 'RUB', contractKind: 'Поставка',
    contractNumber: `N-${id}`, invoiced: 0, paid: 0, unallocated: 0, debt: 0, invoiceCount: 0,
    plannedDueAt: null, createdAt: '2030-01-01T00:00:00Z', updatedAt: '2030-01-01T00:00:00Z' };
}
let snapshot: WorkflowHomeSnapshot;
const query = () => workflowHomeQuerySchema.parse({ scope: 'all', tab: 'deal', today: '2030-02-01', limit: 1,
  sort: { key: 'amount', dir: 1 } });
beforeEach(() => {
  vi.clearAllMocks();
  snapshot = { cases: [contract(1, 'Первый'), contract(2, 'Второй'), contract(3, 'Третий')], invoices: [],
    parties: [{ id: 9, title: 'Клиент', inn: '1234567890', city: null, region: null, lat: null, lon: null }],
    stages: { deal: [], contract: [{ key: 'new', name: 'Новый', color: '#000' }] } };
  mocks.snapshot.mockImplementation(async () => snapshot);
});

describe('server workflow page boundary', () => {
  it('loads one authorized projection and returns a page with complete totals', async () => {
    const result = await queryWorkflowHome(viewer, query());
    expect(mocks.snapshot).toHaveBeenCalledOnce();
    expect(mocks.snapshot).toHaveBeenCalledWith(viewer, 'all');
    expect(result.rows).toHaveLength(1);
    expect(result.total).toBe(3);
    expect(result.footTotals.sum).toBe(60);
    expect(result.nextOffset).toBe(1);
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
    for (const key of ['cases', 'invoices', 'parties']) expect(result).not.toHaveProperty(key);
  });

  it('does not bind the revision to incidental top-level array or object order', () => {
    const before = workflowHomeRevision(snapshot);
    const reordered: WorkflowHomeSnapshot = { stages: snapshot.stages, parties: [...snapshot.parties].reverse(),
      invoices: [...snapshot.invoices].reverse(), cases: [...snapshot.cases].reverse() };
    expect(workflowHomeRevision(reordered)).toBe(before);
    expect(snapshot.cases.map(item => item.id)).toEqual([1, 2, 3]);
  });

  it('rejects a later page after source changes instead of mixing two lists', async () => {
    const first = await queryWorkflowHome(viewer, query());
    snapshot.cases[0] = { ...snapshot.cases[0]!, title: 'Изменено' };
    const next = workflowHomeQuerySchema.parse({ ...query(), offset: 1, revision: first.revision });
    await expect(queryWorkflowHome(viewer, next)).rejects.toMatchObject({ status: 409, code: 'WORKFLOW_SNAPSHOT_CHANGED' });
  });

  it('exports every filtered row regardless of visible page and preserves revision checks', async () => {
    const revision = workflowHomeRevision(snapshot);
    const input = workflowHomeExportSchema.parse({ ...query(), offset: 1, revision, columns: ['cl', 'amount'] });
    const result = await exportWorkflowHome(viewer, input);
    expect(result.count).toBe(3);
    expect(result.csv).toContain('Клиент;1;10');
    expect(result.csv).toContain('Клиент;3;30');
    snapshot.cases.pop();
    await expect(exportWorkflowHome(viewer, input)).rejects.toMatchObject({ status: 409 });
  });

  it('refuses an oversized export explicitly rather than returning a partial file', async () => {
    snapshot.cases = Array.from({ length: 20_001 }, (_, index) => contract(index + 1, `Договор ${index + 1}`));
    await expect(exportWorkflowHome(viewer, workflowHomeExportSchema.parse({ ...query(), columns: ['cl'] })))
      .rejects.toMatchObject({ status: 413 });
  });

  it('navigates across page boundaries without returning the whole order', async () => {
    const input = workflowHomeNeighborsSchema.parse({ ...query(), caseId: 2 });
    expect(await workflowHomeCaseNeighbors(viewer, input)).toEqual({ previousId: 1, nextId: 3, total: 3, position: 1 });
  });

  it('propagates access denial instead of creating an empty successful page', async () => {
    mocks.snapshot.mockRejectedValue(Object.assign(new Error('Нет доступа'), { status: 403 }));
    await expect(queryWorkflowHome(viewer, query())).rejects.toMatchObject({ status: 403 });
  });
});

describe('workflow linking options outside the visible page', () => {
  it('searches only the authorized client cases and pages stable options', async () => {
    snapshot.cases.push({ ...contract(4, 'Чужой клиент'), partyId: 10 });
    const first = await workflowHomeLinkTargets(viewer, workflowHomeLinkTargetsSchema.parse({ scope: 'all', partyId: 9, limit: 1 }));
    expect(first.total).toBe(3);
    expect(first.rows).toHaveLength(1);
    expect(first.nextOffset).toBe(1);
    const searched = await workflowHomeLinkTargets(viewer, workflowHomeLinkTargetsSchema.parse({ scope: 'all', partyId: 9, search: 'N-3' }));
    expect(searched.rows).toEqual([{ id: 3, title: 'Третий', kind: 'contract' }]);
    expect(mocks.snapshot).toHaveBeenCalledWith(viewer, 'all');
  });

  it('does not reveal an unexposed client through a requested id', async () => {
    snapshot.cases = snapshot.cases.map(item => ({ ...item, partyId: null }));
    expect(await workflowHomeLinkTargets(viewer, workflowHomeLinkTargetsSchema.parse({ partyId: 9 })))
      .toEqual({ rows: [], total: 0, nextOffset: null });
  });
});
