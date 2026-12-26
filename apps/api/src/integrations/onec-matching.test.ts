import { describe, expect, it, vi } from 'vitest';
import { contractNumberKey, innKey, linkOnecContracts, matchContracts } from './onec-matching.js';
import { normalizeOnecDocument } from './onec-documents.js';
import type { Db } from '../db.js';

const INN = '7700000016';
const OTHER_INN = '1435654321';

describe('ключ номера договора', () => {
  it('убирает знак номера, пробелы, регистр и хвост с датой', () => {
    expect(contractNumberKey('№ в-42 от 25.02.2019')).toBe('В-42');
    expect(contractNumberKey('В-42')).toBe('В-42');
    expect(contractNumberKey('  ')).toBeNull();
    expect(contractNumberKey(null)).toBeNull();
  });

  it('принимает только ИНН из 10 или 12 цифр', () => {
    expect(innKey(` ${INN} `)).toBe(INN);
    expect(innKey('123')).toBeNull();
    expect(innKey(7700000016)).toBeNull();
  });
});

describe('сопоставление договоров 1С и ERP', () => {
  it('связывает только при совпадении номера и ИНН', () => {
    const links = matchContracts(
      [{ id: 'a', number: '№ 42 от 01.02.2020', inn: INN }, { id: 'b', number: '42', inn: OTHER_INN }],
      [{ id: 7, number: '42', inn: INN }],
    );
    expect([...links]).toEqual([['a', 7]]);
  });

  it('не выбирает из нескольких кандидатов ни с одной стороны', () => {
    expect(matchContracts(
      [{ id: 'a', number: '42', inn: INN }],
      [{ id: 7, number: '42', inn: INN }, { id: 8, number: '№42', inn: INN }],
    ).size).toBe(0);
    expect(matchContracts(
      [{ id: 'a', number: '42', inn: INN }, { id: 'b', number: '42', inn: INN }],
      [{ id: 7, number: '42', inn: INN }],
    ).size).toBe(0);
  });

  it('без номера или ИНН не связывает', () => {
    expect(matchContracts([{ id: 'a', number: null, inn: INN }], [{ id: 7, number: null, inn: INN }]).size).toBe(0);
    expect(matchContracts([{ id: 'a', number: '42', inn: null }], [{ id: 7, number: '42', inn: null }]).size).toBe(0);
  });
});

describe('договор УНФ', () => {
  const party = 'cccccccc-0000-4000-8000-000000000003';
  it('берёт номер, дату и контрагента из полей УНФ и ИНН из справочника', () => {
    const doc = normalizeOnecDocument('contract', {
      Ref_Key: 'aaaaaaaa-0000-4000-8000-000000000001', DeletionMark: false,
      Owner: party, НомерДоговора: 'В-42', ДатаДоговора: '2019-02-25T00:00:00', Сумма: 0,
      Description: 'Дог№В-32 от 25.02.2019г',
    }, { innByParty: new Map([[party, INN]]) });
    expect(doc).toMatchObject({ number: 'В-42', issuedAt: '2019-02-25', amount: null });
    expect(doc.payload).toMatchObject({ counterpartyRef: party, counterpartyInn: INN });
  });
});

describe('ручная привязка договора 1С', () => {
  it('сопоставление на синхронизации не трогает договор, привязанный или отвязанный вручную', async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    await linkOnecContracts({ query } as unknown as Db, 1, 'a'.repeat(64));
    const sqls = (query.mock.calls as unknown as Array<[string]>).map(([sql]) => sql);
    const update = sqls.find(sql => /SET record_id/.test(sql));
    expect(update).toBeDefined();
    expect(update).toContain('d.manual_linked_at IS NULL');
  });
});

describe('контрагент договора УНФ в выгрузке', () => {
  const party = 'cccccccc-0000-4000-8000-000000000003';
  it('запоминает название и КПП клиента из справочника 1С — по ним заводят карточку в ERP', () => {
    const doc = normalizeOnecDocument('contract', {
      Ref_Key: 'aaaaaaaa-0000-4000-8000-000000000001', DeletionMark: false, Owner: party, НомерДоговора: '7',
    }, { innByParty: new Map([[party, INN]]),
      partyByRef: new Map([[party, { name: 'Север', fullName: 'ООО «Север»', kpp: '770001001' }]]) });
    expect(doc.payload).toMatchObject({ counterpartyInn: INN, counterpartyName: 'Север', counterpartyFullName: 'ООО «Север»', counterpartyKpp: '770001001' });
  });

  it('без справочника названия нет, а не пустая строка', () => {
    const doc = normalizeOnecDocument('invoice', { Ref_Key: 'aaaaaaaa-0000-4000-8000-000000000002', DeletionMark: false, Контрагент_Key: party });
    expect(doc.payload.counterpartyName).toBeNull();
    expect(doc.payload.counterpartyKpp).toBeNull();
  });
});
