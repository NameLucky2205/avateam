import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(async () => 1),
  hiddenIds: vi.fn(async () => [] as number[]),
  hasPermissionRole: vi.fn(() => false),
  withRecordActor: vi.fn((_actorId: number | null | undefined, fn: () => Promise<unknown>) => fn()),
  recordReadScopeSql: vi.fn((viewer: { userId: number }, params: unknown[]) => {
    params.push(viewer.userId);
    return `AND r.author_id IS DISTINCT FROM $${params.length}`;
  }),
  withInvoiceDue: vi.fn(async (rows: unknown[]) => rows),
  writtenOffByInvoice: vi.fn(async () => new Map<number, number>()),
  paidByInvoice: vi.fn(async (rows: Array<Record<string, unknown>>) => new Map(
    rows.map(row => [Number(row.id), row.paid_amount == null ? null : Number(row.paid_amount)]),
  )),
  workflowHome: vi.fn(),
  workflowHomeSnapshot: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../dev/project-access.js', () => ({ hiddenProjectRecordIds: mocks.hiddenIds }));
vi.mock('../permission-context.js', () => ({ hasPermissionRole: mocks.hasPermissionRole }));
vi.mock('../records/scope.js', () => ({
  recordReadScopeSql: mocks.recordReadScopeSql,
  withRecordActor: mocks.withRecordActor,
}));
vi.mock('./invoice-due.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./invoice-due.js')>(),
  withInvoiceDue: mocks.withInvoiceDue,
}));
vi.mock('../crm/collection-store.js', () => ({ writtenOffByInvoice: mocks.writtenOffByInvoice }));
vi.mock('./model.js', () => ({
  money: (value: unknown) => (value == null || value === '' ? null : Number(value)),
  paidByInvoice: mocks.paidByInvoice,
  workflowError: (message: string, status = 400) => { throw Object.assign(new Error(message), { status }); },
}));
vi.mock('./home.js', () => ({
  workflowHome: mocks.workflowHome,
  workflowHomeSnapshot: mocks.workflowHomeSnapshot,
}));

import { ARCHIVE_UPDATE_CHUNK, archiveUnpaidInvoices } from './invoice-archive.js';

const admin = { userId: 81, role: 'admin' as const, isStaff: true };
const member = { userId: 82, role: 'member' as const, isStaff: true };

const rawInvoice = (id: number, issuedAt: string, recordId: number | null, patch: Record<string, unknown> = {}) => ({
  id,
  account_id: 1,
  provider: 'onec',
  record_id: recordId,
  counterparty_id: 10,
  source_key: 's',
  external_contract_id: 'c1',
  state: 'posted',
  issued_at: issuedAt,
  due_at: issuedAt,
  amount: '100.00',
  paid_amount: '0',
  currency: 'RUB',
  ...patch,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountId.mockResolvedValue(1);
  mocks.hiddenIds.mockResolvedValue([]);
  mocks.hasPermissionRole.mockReturnValue(false);
  mocks.withRecordActor.mockImplementation((_actorId, fn) => fn());
  mocks.withInvoiceDue.mockImplementation(async (rows) => rows);
  mocks.writtenOffByInvoice.mockResolvedValue(new Map());
  mocks.paidByInvoice.mockImplementation(async (rows: Array<Record<string, unknown>>) => new Map(
    rows.map(row => [Number(row.id), row.paid_amount == null ? null : Number(row.paid_amount)]),
  ));
});

describe('#563 · лёгкая проекция архивирования счетов (H-1)', () => {
  it('архивирует >4000 счетов пачками по 500 без вызова workflowHomeSnapshot и без загрузки контрагентов/карточек', async () => {
    const rows = [
      ...Array.from({ length: 4050 }, (_, index) => rawInvoice(index + 1, '2024-06-15', 2600 + index)),
      rawInvoice(9001, '2026-06-15', 2601),
      rawInvoice(9002, '2024-01-10', 2602, { paid_amount: '100.00' }),
      rawInvoice(9003, '2024-02-10', 2603, { paid_amount: '0' }),
    ];
    mocks.writtenOffByInvoice.mockResolvedValue(new Map([[9003, 100]]));
    mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('UPDATE document_workflow_external_documents')) {
        return { rowCount: (params[0] as number[]).length, rows: [] };
      }
      return { rows, rowCount: rows.length };
    });

    const preview = await archiveUnpaidInvoices(admin, '2025-01-01', false, 'Старше 2025');
    expect(mocks.workflowHomeSnapshot).not.toHaveBeenCalled();
    expect(mocks.workflowHome).not.toHaveBeenCalled();
    expect(mocks.withRecordActor).toHaveBeenCalledWith(admin.userId, expect.any(Function));
    expect(mocks.recordReadScopeSql).toHaveBeenCalledTimes(2);
    expect(preview).toEqual({
      count: 4050,
      rest: 405_000,
      unknown: 0,
      byYear: { '2024': { count: 4050, rest: 405_000 } },
      applied: false,
      archived: 0,
    });

    // Предпросмотр делает только 1 SELECT-кандидатов, без UPDATE, _dadata, stages, assignees и договоров 1С.
    expect(mocks.query).toHaveBeenCalledTimes(1);
    const selectSql = String(mocks.query.mock.calls[0]?.[0]);
    expect(selectSql).toContain("d.archived_at IS NULL");
    expect(selectSql).toContain("d.issued_at < $2::date");
    expect(selectSql).toContain("r.account_id=d.account_id");
    expect(selectSql).not.toContain('jsonb_to_record');
    expect(selectSql).not.toContain('record_assignees');
    expect(selectSql).not.toContain('status_set_id');
    expect(selectSql).not.toContain("c.kind='contract'");

    mocks.query.mockClear();
    const applied = await archiveUnpaidInvoices(admin, '2025-01-01', true, 'Старше 2025');
    expect(mocks.workflowHomeSnapshot).not.toHaveBeenCalled();
    expect(applied.applied).toBe(true);
    expect(applied.archived).toBe(4050);

    const updateCalls = (mocks.query.mock.calls as Array<[string, unknown[]]>).filter(([sql]) =>
      sql.includes('UPDATE document_workflow_external_documents'));
    expect(ARCHIVE_UPDATE_CHUNK).toBe(500);
    expect(updateCalls).toHaveLength(9);
    expect(updateCalls.map(([, params]) => (params[0] as number[]).length)).toEqual([
      500, 500, 500, 500, 500, 500, 500, 500, 50,
    ]);
    for (const [sql, params] of updateCalls) {
      expect(sql).toContain('account_id=$4');
      expect(sql).toContain('archived_at IS NULL');
      expect(params[1]).toBe(admin.userId);
      expect(params[2]).toBe('Старше 2025');
      expect(params[3]).toBe(1);
    }
    const archivedIds = updateCalls.flatMap(([, params]) => params[0] as number[]);
    expect(archivedIds).toHaveLength(4050);
    expect(new Set(archivedIds).size).toBe(4050);
  });

  it('ограничивает одиночный запуск на аккаунт (409), изолирует разные аккаунты и снимает блокировку в finally', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    mocks.query.mockImplementation(async () => {
      await firstGate;
      return { rows: [], rowCount: 0 };
    });

    const first = archiveUnpaidInvoices(admin, '2025-01-01', false, 'Первый');
    // Даём первому вызову дойти до pool.query и занять блокировку аккаунта 1.
    await vi.waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));

    // Повторный запуск в том же аккаунте получает 409 и не сбрасывает блокировку первого.
    await expect(archiveUnpaidInvoices(admin, '2025-01-01', true, 'Дубль'))
      .rejects.toMatchObject({ status: 409 });
    await expect(archiveUnpaidInvoices(admin, '2025-01-01', false, 'Ещё дубль'))
      .rejects.toMatchObject({ status: 409 });

    // Другой аккаунт не заблокирован.
    mocks.accountId.mockResolvedValueOnce(2);
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(archiveUnpaidInvoices(admin, '2025-01-01', false, 'Аккаунт 2'))
      .resolves.toMatchObject({ count: 0, applied: false, archived: 0 });

    releaseFirst();
    await expect(first).resolves.toMatchObject({ count: 0, applied: false, archived: 0 });

    // После завершения блокировка снята.
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(archiveUnpaidInvoices(admin, '2025-01-01', false, 'После завершения'))
      .resolves.toMatchObject({ count: 0, applied: false, archived: 0 });
  });

  it('снимает блокировку при ошибке и прерывании по AbortSignal; отклоняет не-администратора с 403', async () => {
    await expect(archiveUnpaidInvoices(member, '2025-01-01', false, 'Запрет'))
      .rejects.toMatchObject({ status: 403 });

    mocks.query.mockRejectedValueOnce(new Error('db failure'));
    await expect(archiveUnpaidInvoices(admin, '2025-01-01', false, 'Сбой'))
      .rejects.toThrow('db failure');

    // После сбоя аккаунт снова свободен.
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(archiveUnpaidInvoices(admin, '2025-01-01', false, 'Повтор'))
      .resolves.toMatchObject({ count: 0 });

    // Прерванный сигнал останавливает выполнение и не оставляет блокировку.
    const ac = new AbortController();
    ac.abort();
    await expect(archiveUnpaidInvoices(admin, '2025-01-01', true, 'Отменено', ac.signal))
      .rejects.toThrow();
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(archiveUnpaidInvoices(admin, '2025-01-01', false, 'После отмены'))
      .resolves.toMatchObject({ count: 0 });
  });
});
