import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  txQuery: vi.fn(),
  can: vi.fn(),
  createRecord: vi.fn(),
  deleteRecord: vi.fn(),
  getRecord: vi.fn(),
  propagateContractLinks: vi.fn(),
}));
vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: async (fn: (db: { query: typeof mocks.txQuery }) => Promise<unknown>) => fn({ query: mocks.txQuery }),
}));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../records.js', () => ({
  createRecord: mocks.createRecord,
  deleteRecord: mocks.deleteRecord,
  getRecord: mocks.getRecord,
  isRecordAuditor: async () => false,
}));
vi.mock('../integrations/onec-documents.js', () => ({
  propagateContractLinks: mocks.propagateContractLinks,
}));
import {
  contractFromOnec, createContractFromOnec, linkOnecContract, linkState, onecContractTitle, sameClient,
  seesUnmatchedOnec, unlinkOnecContract,
} from './onec-links.js';

describe('договор 1С: состояние привязки', () => {
  it('ручное решение главнее автоматического, а ручное «отвязать» — тоже решение', () => {
    expect(linkState({ record_id: 5, manual_record_id: 5, manual_linked_at: '2026-10-12T10:00:00Z' })).toBe('manual');
    expect(linkState({ record_id: null, manual_record_id: null, manual_linked_at: '2026-10-12T10:00:00Z' })).toBe('unlinked');
    expect(linkState({ record_id: 5, manual_record_id: null, manual_linked_at: null })).toBe('auto');
    expect(linkState({ record_id: null, manual_record_id: null, manual_linked_at: null })).toBe('none');
  });
});

describe('договор 1С: тот же клиент', () => {
  it('сравнивает контрагента ERP, а при дубле ИНН в ERP — ИНН клиента карточки', () => {
    expect(sameClient({ counterpartyId: 3, inn: null }, { counterpartyId: 3, inn: '7700000016' })).toBe(true);
    expect(sameClient({ counterpartyId: 4, inn: '1435654321' }, { counterpartyId: 3, inn: '7700000016' })).toBe(false);
    expect(sameClient({ counterpartyId: 4, inn: '7700000016' }, { counterpartyId: null, inn: '7700000016' })).toBe(true);
  });

  it('без клиента у карточки или без ИНН в 1С привязать не к кому', () => {
    expect(sameClient({ counterpartyId: null, inn: null }, { counterpartyId: 3, inn: '7700000016' })).toBe(false);
    expect(sameClient({ counterpartyId: 4, inn: '7700000016' }, { counterpartyId: null, inn: null })).toBe(false);
    expect(sameClient({ counterpartyId: 4, inn: '123' }, { counterpartyId: null, inn: '123' })).toBe(false);
  });
});

describe('договор ERP из договора 1С', () => {
  it('название с номером и датой с годом', () => {
    expect(onecContractTitle('В-42', '2019-02-25')).toBe('Договор № В-42 от 25.02.2019');
    expect(onecContractTitle('В-42', null)).toBe('Договор № В-42');
    expect(onecContractTitle('', null)).toBe('Договор из 1С');
  });

  it('переносит номер, клиента и сумму; суммы нет — поле пустое, а не ноль', () => {
    expect(contractFromOnec({ number: 'В-42', issued_at: '2019-02-25', amount: '120000.50' }, 3, 81)).toEqual({
      objectTypeKey: 'contract', title: 'Договор № В-42 от 25.02.2019', counterpartyId: 3,
      data: { number: 'В-42', amount: 120000.5 }, assigneeIds: [81],
    });
    expect(contractFromOnec({ number: '', issued_at: null, amount: null }, null, 81).data).toEqual({});
  });
});

describe('договор 1С без клиента в ERP', () => {
  it('виден только владельцу и администратору', () => {
    expect(seesUnmatchedOnec('owner')).toBe(true);
    expect(seesUnmatchedOnec('admin')).toBe(true);
    expect(seesUnmatchedOnec('member')).toBe(false);
  });
});

describe('#564 · повторное создание договора ERP из договора 1С после удаления прежнего в Корзину', () => {
  const viewer = { userId: 81, role: 'admin' as const, isStaff: true };
  const docRow = (patch: Record<string, unknown> = {}) => ({
    id: 12,
    source_key: 'src-1',
    external_id: 'ext-c1',
    number: 'В-42',
    issued_at: '2026-02-25',
    amount: '150000.00',
    record_id: 500,
    live_record_id: null,
    counterparty_id: 3,
    inn: '7700000016',
    manual_linked_at: '2026-03-01T00:00:00Z',
    ...patch,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.can.mockResolvedValue(true);
    mocks.getRecord.mockResolvedValue({ id: 3, objectTypeKey: 'counterparty' });
    mocks.createRecord.mockResolvedValue({ id: 777 });
    mocks.deleteRecord.mockResolvedValue(undefined);
    mocks.propagateContractLinks.mockResolvedValue(undefined);
  });

  it('разрешает создать новый договор ERP, если прежний договор удалён (live_record_id = null), и атомарно заменяет привязку', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [docRow()] });
    mocks.txQuery.mockResolvedValueOnce({ rows: [{ account_id: 1 }] });

    const created = await createContractFromOnec(12, viewer);
    expect(created).toEqual({ recordId: 777 });
    expect(mocks.createRecord).toHaveBeenCalledOnce();
    const [updateSql, updateParams] = mocks.txQuery.mock.calls[0] as [string, unknown[]];
    expect(updateSql).toContain('record_id IS NULL OR NOT EXISTS');
    expect(updateSql).toContain('r.deleted_at IS NULL');
    expect(updateParams).toEqual([12, 777, 81]);
    expect(mocks.propagateContractLinks).toHaveBeenCalledWith(expect.anything(), 1, 'src-1', ['ext-c1']);
    expect(mocks.deleteRecord).not.toHaveBeenCalled();
  });

  it('отклоняет с 409, если договор 1С привязан к действующей (неудалённой) карточке ERP', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [docRow({ live_record_id: 500 })] });

    await expect(createContractFromOnec(12, viewer)).rejects.toMatchObject({ status: 409 });
    expect(mocks.createRecord).not.toHaveBeenCalled();
    expect(mocks.txQuery).not.toHaveBeenCalled();
  });

  it('при гонке (прежнюю карточку восстановили или договор успели привязать) удаляет лишнюю карточку и возвращает 409', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [docRow()] });
    mocks.txQuery.mockResolvedValueOnce({ rows: [] });

    await expect(createContractFromOnec(12, viewer)).rejects.toMatchObject({ status: 409 });
    expect(mocks.createRecord).toHaveBeenCalledOnce();
    expect(mocks.deleteRecord).toHaveBeenCalledWith(777, viewer);
    expect(mocks.propagateContractLinks).not.toHaveBeenCalled();
  });
});

describe('#717 · защита linkOnecContract / unlinkOnecContract от гонки TOCTOU под FOR UPDATE', () => {
  const viewer = { userId: 81, role: 'member' as const, isStaff: true };
  const docRow = (patch: Record<string, unknown> = {}) => ({
    id: 12,
    source_key: 'src-1',
    external_id: 'ext-c1',
    number: 'В-42',
    issued_at: '2026-02-25',
    amount: '150000.00',
    record_id: null,
    live_record_id: null,
    counterparty_id: 3,
    inn: '7700000016',
    manual_linked_at: null,
    ...patch,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.can.mockResolvedValue(true);
    mocks.propagateContractLinks.mockResolvedValue(undefined);
    mocks.getRecord.mockImplementation(async (id: number) => {
      if (id === 101) return { id: 101, objectTypeKey: 'deal', counterpartyId: 3 };
      if (id === 3) return { id: 3, objectTypeKey: 'counterparty' };
      return null;
    });
  });

  const lockedRow = (patch: Record<string, unknown> = {}) => ({
    account_id: 1,
    record_id: null,
    has_live_record: false,
    counterparty_id: 3,
    inn: '7700000016',
    manual_linked_at: null,
    ...patch,
  });

  it('linkOnecContract блокирует строку FOR UPDATE OF d и возвращает 409, если договор успели привязать к чужой сделке', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [docRow({ record_id: null, live_record_id: null })] }) // contractDoc
      .mockResolvedValueOnce({ rows: [{ inn: '7700000016' }] }); // partyInn
    // Между проверкой прав и транзакцией другой пользователь привязал договор к сделке #999
    mocks.txQuery.mockResolvedValueOnce({
      rows: [lockedRow({ record_id: 999, has_live_record: true })],
    });

    await expect(linkOnecContract(12, 101, viewer)).rejects.toMatchObject({ status: 409 });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
    expect(String(mocks.txQuery.mock.calls[0]?.[0])).toContain('FOR UPDATE OF d');
    expect(mocks.propagateContractLinks).not.toHaveBeenCalled();
  });

  it('linkOnecContract возвращает 409, если удалённая карточка прежней привязки была восстановлена из Корзины во время запроса', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [docRow({ record_id: 500, live_record_id: null })] })
      .mockResolvedValueOnce({ rows: [{ inn: '7700000016' }] });
    mocks.txQuery.mockResolvedValueOnce({
      rows: [lockedRow({ record_id: 500, has_live_record: true })],
    });

    await expect(linkOnecContract(12, 101, viewer)).rejects.toMatchObject({ status: 409 });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
    expect(mocks.propagateContractLinks).not.toHaveBeenCalled();
  });

  it('linkOnecContract возвращает 409, если синхронизация 1С успела сменить counterparty_id договора до блокировки', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [docRow({ record_id: null, live_record_id: null })] })
      .mockResolvedValueOnce({ rows: [{ inn: '7700000016' }] });
    mocks.txQuery.mockResolvedValueOnce({
      rows: [lockedRow({ counterparty_id: 99 })],
    });

    await expect(linkOnecContract(12, 101, viewer)).rejects.toMatchObject({ status: 409 });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
    expect(mocks.propagateContractLinks).not.toHaveBeenCalled();
  });

  it('linkOnecContract возвращает 409, если целевую карточку успели удалить или сменить у неё клиента во время запроса', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [docRow({ record_id: null, live_record_id: null })] })
      .mockResolvedValueOnce({ rows: [{ inn: '7700000016' }] });
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [lockedRow()] })
      .mockResolvedValueOnce({ rows: [{ counterparty_id: 88 }] });

    await expect(linkOnecContract(12, 101, viewer)).rejects.toMatchObject({ status: 409 });
    expect(mocks.txQuery).toHaveBeenCalledTimes(2);
    expect(mocks.propagateContractLinks).not.toHaveBeenCalled();
  });

  it('linkOnecContract обновляет привязку и вызывает propagateContractLinks, если состояние под FOR UPDATE совпадает', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [docRow({ record_id: null, live_record_id: null })] })
      .mockResolvedValueOnce({ rows: [{ inn: '7700000016' }] });
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [lockedRow()] })
      .mockResolvedValueOnce({ rows: [{ counterparty_id: 3 }] })
      .mockResolvedValueOnce({ rows: [] });

    await expect(linkOnecContract(12, 101, viewer)).resolves.toEqual({ recordId: 101 });
    expect(mocks.txQuery).toHaveBeenCalledTimes(3);
    expect(mocks.propagateContractLinks).toHaveBeenCalledWith(expect.anything(), 1, 'src-1', ['ext-c1']);
  });

  it('unlinkOnecContract возвращает 409, если договор успели перепривязать к другой сделке до транзакции', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [docRow({ record_id: 101, live_record_id: 101, manual_linked_at: '2026-03-01T00:00:00Z' })],
    });
    mocks.txQuery.mockResolvedValueOnce({
      rows: [lockedRow({ record_id: 999, has_live_record: true, manual_linked_at: '2026-03-01T00:00:00Z' })],
    });

    await expect(unlinkOnecContract(12, viewer)).rejects.toMatchObject({ status: 409 });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
    expect(mocks.propagateContractLinks).not.toHaveBeenCalled();
  });
});
