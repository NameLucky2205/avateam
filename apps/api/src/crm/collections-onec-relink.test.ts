import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  caseDetail: vi.fn(),
  requireCase: vi.fn(),
  notifyMany: vi.fn(),
  emit: vi.fn(),
  can: vi.fn(async () => true),
  getRecord: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  currentAccountId: () => 1,
  tx: async (fn: (db: { query: typeof mocks.txQuery }) => unknown) => fn({ query: mocks.txQuery }),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
vi.mock('../permission-context.js', () => ({
  hasPermissionRole: () => false,
  runWithActorPermissions: async (_id: number, fn: () => unknown) => fn(),
}));
vi.mock('../document-workflows/model.js', () => ({
  caseDetail: mocks.caseDetail,
  requireCase: mocks.requireCase,
  workflowError: (message: string, status = 400): never => {
    throw Object.assign(new Error(message), { status });
  },
}));
vi.mock('../document-workflows/home.js', () => ({ workflowHome: vi.fn() }));
vi.mock('../records/scope.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../notifications.js', () => ({ notifyMany: mocks.notifyMany }));
vi.mock('../events.js', () => ({ emit: mocks.emit }));
vi.mock('../records.js', () => ({
  createRecord: vi.fn(),
  deleteRecord: vi.fn(),
  getRecord: mocks.getRecord,
}));

import { propagateContractLinks } from '../integrations/onec-documents.js';
import { linkOnecContract } from '../document-workflows/onec-links.js';
import { advanceCollection } from './collections.js';
import type { Db } from '../db.js';

const viewer = { userId: 7, role: 'admin' as const, isStaff: true };
const SOURCE_KEY = 'b'.repeat(64);
const CONTRACT_EXT_ID = 'bbbbbbbb-0000-4000-8000-000000000002';

const invoiceOnRecordB = {
  id: 88,
  caseId: 200,
  match: 'contract',
  state: 'posted',
  number: 'INV-88',
  amount: 5000,
  paidAmount: 0,
  writtenOffAmount: 5000,
  dueAt: '2026-01-01',
  issuedAt: '2026-01-01',
  currency: 'RUB',
  provider: 'onec',
  externalId: 'invoice-88',
  externalContractId: CONTRACT_EXT_ID,
  syncedAt: '2026-01-01T12:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.poolQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  mocks.txQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  mocks.can.mockResolvedValue(true);
});

describe('#554: перепривязка договора 1С обновляет crm_collections.record_id', () => {
  it('propagateContractLinks переносит crm_collections.record_id для счетов договора в той же транзакции', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [], rowCount: 1 }));
    await propagateContractLinks({ query: dbQuery } as unknown as Db, 1, SOURCE_KEY, [CONTRACT_EXT_ID]);

    expect(dbQuery).toHaveBeenCalledTimes(2);
    const [docUpdateSql, docUpdateParams] = dbQuery.mock.calls[0] as unknown as [string, unknown[]];
    const [colUpdateSql, colUpdateParams] = dbQuery.mock.calls[1] as unknown as [string, unknown[]];

    expect(docUpdateSql).toContain('UPDATE document_workflow_external_documents i SET record_id=');
    expect(docUpdateParams).toEqual([1, SOURCE_KEY, [CONTRACT_EXT_ID]]);

    expect(colUpdateSql).toContain('UPDATE crm_collections c SET record_id=i.record_id');
    expect(colUpdateSql).toContain('FROM document_workflow_external_documents i');
    expect(colUpdateSql).toContain('c.account_id=$1');
    expect(colUpdateSql).toContain('c.invoice_id=i.id');
    expect(colUpdateSql).toContain("i.kind='invoice'");
    expect(colUpdateSql).toContain('i.record_id IS NOT NULL');
    expect(colUpdateSql).toContain('c.record_id IS DISTINCT FROM i.record_id');
    expect(colUpdateSql).toContain('i.external_contract_id = ANY($3::text[])');
    expect(colUpdateParams).toEqual([1, SOURCE_KEY, [CONTRACT_EXT_ID]]);
  });

  it('propagateContractLinks при полной синхронизации обновляет все разошедшиеся crm_collections без фильтра по contractIds', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    await propagateContractLinks({ query: dbQuery } as unknown as Db, 5, SOURCE_KEY);

    expect(dbQuery).toHaveBeenCalledTimes(2);
    const [colUpdateSql, colUpdateParams] = dbQuery.mock.calls[1] as unknown as [string, unknown[]];
    expect(colUpdateSql).toContain('UPDATE crm_collections c SET record_id=i.record_id');
    expect(colUpdateSql).toContain('i.record_id IS NOT NULL');
    expect(colUpdateSql).not.toContain('external_contract_id = ANY');
    expect(colUpdateParams).toEqual([5, SOURCE_KEY]);
  });

  it('ручная перепривязка linkOnecContract атомарно обновляет договор, счета и crm_collections в одной транзакции', async () => {
    mocks.requireCase.mockResolvedValue({ id: 200, title: 'Карточка Б', counterpartyId: 50 });
    mocks.getRecord.mockResolvedValue({ id: 50, title: 'ООО Клиент' });
    mocks.poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("kind='contract'")) {
        return {
          rows: [{
            id: 10, source_key: SOURCE_KEY, external_id: CONTRACT_EXT_ID, number: 'Д-1',
            issued_at: '2026-01-01', amount: '5000', record_id: 100, live_record_id: 100, counterparty_id: 50,
            inn: '7700000016', manual_linked_at: null,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('SELECT 1 FROM records')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
      if (sql.includes("data->>'inn'")) return { rows: [{ inn: '7700000016' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE OF d')) {
        return {
          rows: [{
            account_id: 1, record_id: 100, has_live_record: true,
            counterparty_id: 50, inn: '7700000016', manual_linked_at: null,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('SELECT counterparty_id FROM records')) {
        return { rows: [{ counterparty_id: 50 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    await expect(linkOnecContract(10, 200, viewer)).resolves.toEqual({ recordId: 200 });

    const txSqls = mocks.txQuery.mock.calls.map(([sql]) => String(sql));
    expect(txSqls).toHaveLength(5);
    expect(txSqls[0]).toContain('FOR UPDATE OF d');
    expect(txSqls[1]).toContain('SELECT counterparty_id FROM records');
    expect(txSqls[2]).toContain('SET manual_record_id=$2');
    expect(txSqls[3]).toContain('UPDATE document_workflow_external_documents i SET record_id=');
    expect(txSqls[4]).toContain('UPDATE crm_collections c SET record_id=i.record_id');
  });

  it('advanceCollection(restore) на карточке Б восстанавливает ранее разошедшийся crm_collections.record_id с карточки А на Б', async () => {
    mocks.requireCase.mockResolvedValue({ id: 200, title: 'Карточка Б', counterpartyId: 50 });
    mocks.caseDetail.mockResolvedValue({
      record: { id: 200, title: 'Карточка Б' },
      party: null,
      invoices: [invoiceOnRecordB],
    });
    // До фикса crm_collections.record_id указывал на старую карточку 100,
    // тогда как сам счёт уже перенесён на карточку 200.
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT * FROM crm_collections')) {
        return {
          rows: [{ revision: 2, record_id: 100, stage: 'written_off', writeoff_previous_stage: 'claim' }],
          rowCount: 1,
        };
      }
      if (sql.includes('SELECT record_id FROM document_workflow_external_documents')) {
        return { rows: [{ record_id: 200 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    await expect(
      advanceCollection(200, 88, viewer, { action: 'restore', revision: 2, reason: 'Оплата поступила' }),
    ).resolves.toMatchObject({ recordId: 200, letter: null });

    const update = mocks.txQuery.mock.calls.find(([sql]) => String(sql).startsWith('UPDATE crm_collections'));
    expect(update).toBeDefined();
    expect(String(update![0])).toContain('SET record_id=$10');
    expect(update![1]![9]).toBe(200);
    expect(update![1]![2]).toBe('claim');
  });

  it('advanceCollection по-прежнему возвращает 409, если счёт в БД реально ушёл на другую карточку', async () => {
    mocks.requireCase.mockResolvedValue({ id: 200, title: 'Карточка Б', counterpartyId: 50 });
    mocks.caseDetail.mockResolvedValue({
      record: { id: 200, title: 'Карточка Б' },
      party: null,
      invoices: [invoiceOnRecordB],
    });
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT * FROM crm_collections')) {
        return {
          rows: [{ revision: 2, record_id: 300, stage: 'written_off', writeoff_previous_stage: 'claim' }],
          rowCount: 1,
        };
      }
      if (sql.includes('SELECT record_id FROM document_workflow_external_documents')) {
        return { rows: [{ record_id: 300 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    await expect(
      advanceCollection(200, 88, viewer, { action: 'restore', revision: 2, reason: 'Оплата поступила' }),
    ).rejects.toMatchObject({ status: 409 });
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).startsWith('UPDATE crm_collections'))).toBe(false);
  });
});
