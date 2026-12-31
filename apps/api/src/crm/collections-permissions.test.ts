import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), caseDetail: vi.fn(), requireCase: vi.fn(), tx: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, currentAccountId: () => 1, tx: mocks.tx }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
vi.mock('../document-workflows/model.js', () => ({ caseDetail: mocks.caseDetail, requireCase: mocks.requireCase }));
vi.mock('../document-workflows/home.js', () => ({ workflowHome: vi.fn() }));
vi.mock('../permissions.js', () => ({ can: vi.fn(async () => true) }));
vi.mock('../notifications.js', () => ({ notifyMany: vi.fn() }));
import { advanceCollection, collectionCase } from './collections.js';

const viewer = { userId: 1, role: 'admin' as const, isStaff: true };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockImplementation(async (sql: string, params: unknown[]) => {
    if (sql.includes('u.permission_role_id')) return { rows: [{ roleId: params[1] === 1 ? 5 : null, active: true, status: 'active' }] };
    return { rows: [] };
  });
  mocks.requireCase.mockResolvedValue({ id: 90, title: 'Договор' });
  mocks.caseDetail.mockResolvedValue({ record: { id: 90, title: 'Договор' }, party: null, invoices: [
    { id: 8, caseId: 90, match: 'contract', state: 'posted', number: '8', amount: 1000, paidAmount: 0, writtenOffAmount: 0, dueAt: '2020-01-01', issuedAt: '2026-01-01', currency: 'RUB' },
  ] });
});

describe('списание и дополнительная роль', () => {
  it('не наследует финансовую привилегию базового администратора через ограничивающую роль', async () => {
    expect((await collectionCase(90, viewer)).mayWriteOff).toBe(false);
    await expect(advanceCollection(90, 8, viewer, { action: 'writeoff', revision: 0, reason: 'Основание' })).rejects.toMatchObject({ status: 403 });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('сохраняет привилегию у администратора без назначенной роли', async () => {
    expect((await collectionCase(90, { ...viewer, userId: 2 })).mayWriteOff).toBe(true);
  });

  it('возвращает per-case canEdit из capabilities сделки/договора (Audit 4 #17)', async () => {
    mocks.caseDetail.mockResolvedValueOnce({
      record: { id: 90, title: 'Договор' },
      party: null,
      invoices: [],
      capabilities: { canEdit: true },
    });
    expect((await collectionCase(90, viewer)).canEdit).toBe(true);

    mocks.caseDetail.mockResolvedValueOnce({
      record: { id: 90, title: 'Договор' },
      party: null,
      invoices: [],
      capabilities: { canEdit: false },
    });
    expect((await collectionCase(90, viewer)).canEdit).toBe(false);
  });
});
