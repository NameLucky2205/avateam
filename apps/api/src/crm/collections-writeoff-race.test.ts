import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), transactionQuery: vi.fn(), caseDetail: vi.fn(), requireCase: vi.fn(), notifyMany: vi.fn(), emit: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, tx: async (fn: (db: { query: typeof mocks.transactionQuery }) => unknown) => fn({ query: mocks.transactionQuery }) }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
vi.mock('../permission-context.js', () => ({ hasPermissionRole: () => false, runWithActorPermissions: async (_id: number, fn: () => unknown) => fn() }));
vi.mock('../document-workflows/model.js', () => ({ caseDetail: mocks.caseDetail, requireCase: mocks.requireCase }));
vi.mock('../document-workflows/home.js', () => ({ workflowHome: vi.fn() }));
vi.mock('../records/scope.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../permissions.js', () => ({ can: vi.fn(async () => true) }));
vi.mock('../notifications.js', () => ({ notifyMany: mocks.notifyMany }));
vi.mock('../events.js', () => ({ emit: mocks.emit }));

import { advanceCollection, collectionCase } from './collections.js';

const viewer = { userId: 7, role: 'admin' as const, isStaff: true };
const invoice = { id: 8, caseId: 90, match: 'contract', state: 'posted', number: '8', amount: 1000,
  paidAmount: 0, writtenOffAmount: 0, dueAt: '2026-01-01', issuedAt: '2026-01-01', currency: 'RUB',
  provider: 'onec', externalId: 'invoice-8', externalContractId: 'contract-90', syncedAt: '2026-01-01T12:00:00Z' };
const detail = (overrides: Record<string, unknown> = {}) => ({ record: { id: 90, title: 'Договор' }, party: null,
  invoices: [{ ...invoice, ...overrides }] });
const writeoff = { action: 'writeoff' as const, revision: 0, reason: 'Безнадёжный долг' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockResolvedValue({ rows: [] });
  mocks.requireCase.mockResolvedValue({ id: 90, title: 'Договор', counterpartyId: null });
  mocks.caseDetail.mockResolvedValue(detail());
  mocks.transactionQuery.mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM document_workflow_external_documents')
    ? [{ id: 8, record_id: 90 }] : sql.includes('SELECT id FROM records') ? [{ id: 90 }]
      : sql.startsWith('SELECT * FROM crm_collections') ? [{ revision: 0, record_id: 90, stage: 'none' }] : [], rowCount: 1 }));
});

describe('списание долга при конкурентной синхронизации 1С (#60758)', () => {
  it.each([
    ['явная оплата счёта', { paidAmount: 1000 }],
    ['новые поступления договора, распределённые на счёт', { paidAmount: 500 }],
    ['изменение суммы 1С', { amount: 900 }],
    ['перенос срока оплаты', { dueAt: '2030-01-01' }],
    ['отмена счёта в 1С', { state: 'not_in_latest_sync' }],
    ['завершение договора', { ownerClosed: true }],
  ])('отказывает 409 до записи корректировки, если после чтения появилась %s', async (_label, changes) => {
    mocks.caseDetail.mockResolvedValueOnce(detail()).mockResolvedValueOnce(detail(changes));
    await expect(advanceCollection(90, 8, viewer, writeoff)).rejects.toMatchObject({ status: 409 });
    expect(mocks.transactionQuery.mock.calls.some(([sql]) => String(sql).includes('UPDATE crm_collections'))).toBe(false);
    expect(mocks.transactionQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO record_actions'))).toBe(false);
  });

  it('блокирует счёт до повторного расчёта и списывает неизменившийся остаток', async () => {
    mocks.caseDetail.mockImplementation(async () => {
      if (mocks.caseDetail.mock.calls.length === 2) {
        expect(mocks.transactionQuery.mock.calls.some(([sql]) => String(sql).includes("kind='invoice' FOR UPDATE"))).toBe(true);
      }
      return detail();
    });
    const result = await advanceCollection(90, 8, viewer, writeoff);
    expect(result.letter).toBeNull();
    const update = mocks.transactionQuery.mock.calls.find(([sql]) => String(sql).startsWith('UPDATE crm_collections'))!;
    expect(update[1][5]).toBe(1000);
  });

  it.each([0.01, 0.49, 0.5])('единый порог для панели и API на остатке %s', async amount => {
    mocks.caseDetail.mockResolvedValue(detail({ amount }));
    expect((await collectionCase(90, viewer)).invoices[0]?.canCollect).toBe(amount >= 0.5);
    if (amount < 0.5) {
      await expect(advanceCollection(90, 8, viewer, writeoff)).rejects.toMatchObject({ status: 400 });
      await expect(advanceCollection(90, 8, viewer, { action: 'reminder', revision: 0 })).rejects.toMatchObject({ status: 400 });
      expect(mocks.transactionQuery).not.toHaveBeenCalled();
    } else await expect(advanceCollection(90, 8, viewer, writeoff)).resolves.toMatchObject({ letter: null });
  });

  it('обычное напоминание сохраняет прежний путь создания задачи без финансовой блокировки', async () => {
    mocks.query.mockResolvedValue({ rows: [], rowCount: 1 });
    mocks.transactionQuery.mockImplementation(async (sql: string) => ({ rows: sql.startsWith('SELECT * FROM crm_collections')
      ? [{ revision: 0, record_id: 90, stage: 'none' }]
      : sql.startsWith('SELECT ot.id') ? [{ id: 1, status_id: 1 }]
        : sql.startsWith('INSERT INTO records') ? [{ id: 100 }] : [], rowCount: 1 }));
    await advanceCollection(90, 8, viewer, { action: 'reminder', revision: 0, assigneeId: 7, dueAt: '2030-01-01' });
    expect(mocks.transactionQuery.mock.calls.some(([sql]) => String(sql).includes('FROM document_workflow_external_documents'))).toBe(false);
    expect(mocks.transactionQuery.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO records'))).toBe(true);
    expect(mocks.notifyMany).toHaveBeenCalledWith(1, [7], 'assigned', expect.any(String), 100, expect.anything());
    expect(mocks.emit).toHaveBeenCalledWith(expect.anything(), { accountId: 1, aggregateType: 'record', aggregateId: 100,
      type: 'record.created', payload: { objectTypeKey: 'task', collection: { invoiceId: 8, stage: 'reminder' } }, actorId: 7 });
  });
});
