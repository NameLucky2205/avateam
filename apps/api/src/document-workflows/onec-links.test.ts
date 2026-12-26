import { describe, expect, it } from 'vitest';
import { contractFromOnec, linkState, onecContractTitle, sameClient, seesUnmatchedOnec } from './onec-links.js';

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
