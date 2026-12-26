import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(), cases: [] as Array<Record<string, unknown>>, invoices: [] as Array<Record<string, unknown>>,
  rules: new Map<string, { canView: boolean }>(), hidden: vi.fn(), scope: vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../permission-context.js', () => ({
  hasPermissionRole: () => false,
  runWithActorPermissions: (_id: number, fn: () => unknown) => fn(),
}));
vi.mock('../records.js', () => ({ recordReadScopeSql: mocks.scope }));
vi.mock('../dev/project-access.js', () => ({ hiddenProjectRecordIds: mocks.hidden }));
vi.mock('../permissions.js', () => ({ fieldRuleCache: () => async () => mocks.rules }));
vi.mock('../crm/collection-store.js', () => ({ writtenOffByInvoice: async () => new Map() }));
vi.mock('./deal-contracts.js', () => ({ contractsOfDeals: async () => new Map(), closedContracts: async () => new Set() }));
vi.mock('./invoice-due.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./invoice-due.js')>(),
  withInvoiceDue: async (rows: unknown[]) => rows,
}));
vi.mock('./onec-contracts.js', () => ({ linkState: () => ({ kind: 'none' }) }));
vi.mock('./model.js', () => ({
  fieldVisible: (rules: Map<string, { canView: boolean }>, key: string) => rules.get(key)?.canView !== false,
  iso: (value: unknown) => value == null ? null : new Date(String(value)).toISOString(),
  money: (value: unknown) => value == null ? null : Number(value),
  paidByInvoice: async (rows: Array<Record<string, unknown>>) => new Map(rows.map(row => [Number(row.id), row.paid_amount == null ? null : Number(row.paid_amount)])),
  workflowError: (message: string, status: number) => { throw Object.assign(new Error(message), { status }); },
}));
import { workflowHome, workflowHomeSnapshot } from './home.js';

const viewer = { userId: 7, role: 'owner' as const, isStaff: true };
const caseRow = (id: number) => ({
  id, kind: 'contract', object_type_id: 20, title: `Contract ${id}`, created_at: '2030-01-01', updated_at: '2030-01-01',
  counterparty_id: 99, stage: 'new', stage_name: 'Новый', stage_color: '#000', stage_active: true,
  amount: null, field_amount: 100, currency: 'RUB', contract_number: `N-${id}`, contract_kind: 'supply', total: 1,
});
const invoiceRow = (id: number) => ({
  id, account_id: 1, provider: 'onec', record_id: 1, counterparty_id: 99, source_key: 'source',
  external_contract_id: null, number: `Invoice ${id}`, state: 'posted', issued_at: new Date().toISOString().slice(0, 10),
  due_at: '2030-02-01', amount: 1, paid_amount: 0, currency: 'RUB',
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rules = new Map();
  mocks.hidden.mockResolvedValue([999]);
  mocks.scope.mockReturnValue('AND r.id <> 999');
  mocks.cases = [caseRow(1)];
  mocks.invoices = [];
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('SELECT id FROM object_types')) return { rows: [{ id: 20 }] };
    if (sql.includes('WITH listed AS')) {
      const rows = mocks.cases.map(row => ({ ...row, total: mocks.cases.length }));
      const limit = /WHERE n<=\$(\d+)/.exec(sql);
      return { rows: limit ? rows.slice(0, Number(params[Number(limit[1]) - 1])) : rows };
    }
    if (sql.includes('JOIN statuses s ON s.status_set_id')) return { rows: [{ kind: 'contract', key: 'new', name: 'Новый', color: '#000' }] };
    if (sql.includes("d.kind='invoice'")) return { rows: mocks.invoices };
    if (sql.includes('jsonb_to_record')) return { rows: [{ id: 99, title: 'Клиент', object_type_id: 30, inn: '1234567890', dadata_city: 'Якутск', dadata_region: 'Якутия', geo_lat: '62', geo_lon: '129' }] };
    return { rows: [] };
  });
});

describe('complete workflow projection for server pagination', () => {
  it('includes cases beyond the legacy 2500 cap and counts their stages', async () => {
    mocks.cases = Array.from({ length: 2501 }, (_, index) => caseRow(index + 1));
    const legacy = await workflowHome(viewer, 'all');
    const full = await workflowHomeSnapshot(viewer, 'all');
    expect(legacy.cases).toHaveLength(2500);
    expect(legacy.truncated.contract).toBe(1);
    expect(full.cases).toHaveLength(2501);
    expect(full.cases.some(item => item.id === 2501)).toBe(true);
    expect(full.stages.contract[0]?.count).toBe(2501);
    expect(full).not.toHaveProperty('limit');
    expect(full).not.toHaveProperty('truncated');
  });

  it('keeps every eligible invoice and preserves case totals before a page cut', async () => {
    mocks.invoices = Array.from({ length: 4001 }, (_, index) => invoiceRow(index + 1));
    const legacy = await workflowHome(viewer, 'all');
    const full = await workflowHomeSnapshot(viewer, 'all');
    expect(legacy.invoices).toHaveLength(4000);
    expect(full.invoices).toHaveLength(4001);
    expect(full.cases[0]).toMatchObject({ invoiced: 4001, debt: 4001, invoiceCount: 4001 });
    expect(full.cases).toEqual(legacy.cases);
  });

  it('preserves visibility and field redaction in the complete projection', async () => {
    mocks.rules = new Map(['amount', 'number', 'kind', 'inn', '_dadata'].map(key => [key, { canView: false }]));
    const full = await workflowHomeSnapshot(viewer, 'mine');
    expect(full.cases[0]).toMatchObject({ amount: null, contractNumber: null, contractKind: null });
    expect(full.parties[0]).toMatchObject({ inn: null, lat: null, lon: null, city: null });
    expect(mocks.scope).toHaveBeenCalledWith(viewer, expect.any(Array), { hiddenIds: [999] });
    const caseCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('WITH listed AS'))!;
    expect(caseCall[0]).toContain('AND r.id <> 999');
    expect(caseCall[0]).toContain("a.role='assignee'");
    expect(caseCall[1]).toContain(viewer.userId);
    await expect(workflowHomeSnapshot({ ...viewer, role: 'member' }, 'all')).rejects.toMatchObject({ status: 403 });
  });

  it('keeps the legacy recent-or-unpaid eligibility and unknown currency semantics', async () => {
    mocks.invoices = [
      { ...invoiceRow(1), issued_at: '2000-01-01', paid_amount: 1 },
      { ...invoiceRow(2), issued_at: '2000-01-01' },
      { ...invoiceRow(3), currency: 'USD' },
      { ...invoiceRow(4), amount: null, paid_amount: null },
    ];
    const full = await workflowHomeSnapshot(viewer, 'all');
    const legacy = await workflowHome(viewer, 'all');
    expect(full.invoices.map(item => item.id)).toEqual([2, 3, 4]);
    expect(full).toEqual({ cases: legacy.cases, invoices: legacy.invoices, parties: legacy.parties, stages: legacy.stages });
    expect(full.cases[0]).toMatchObject({ invoiced: null, debt: null, paid: null });
  });
});
