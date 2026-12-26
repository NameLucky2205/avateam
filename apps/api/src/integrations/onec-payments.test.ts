import { describe, expect, it } from 'vitest';
import { currencyIsoByRef, normalizeOnecPayment } from './onec-payments.js';
import { normalizeOnecDocument } from './onec-documents.js';

const RUB_REF = '531f4c46-1424-11e9-3d81-fa163e521143';
const currencyByRef = currencyIsoByRef([{ Ref_Key: RUB_REF.toUpperCase(), Code: '643' }, { Ref_Key: 'aaaaaaaa-0000-4000-8000-00000000000a', Code: '999' }]);
const payment = {
  Ref_Key: 'c157faf0-1569-11e9-1483-fa163e521143', DeletionMark: false, Posted: true,
  Number: 'НФ00-000001', Date: '2019-01-09T23:59:59', Контрагент_Key: 'e9c2edbe-1565-11e9-1483-fa163e521143',
  ВалютаДенежныхСредств_Key: RUB_REF,
  РасшифровкаПлатежа: [
    { LineNumber: '1', Договор_Key: '0b928fee-1566-11e9-1483-fa163e521143', СуммаПлатежа: 1000, СчетНаОплату: '250ece06-1566-11e9-1483-fa163e521143' },
    { LineNumber: '2', Договор_Key: '0b928fee-1566-11e9-1483-fa163e521144', СуммаПлатежа: 250.5, СчетНаОплату: '' },
  ],
};

describe('валюта 1С', () => {
  it('берёт ISO-код по цифровому коду справочника и не угадывает незнакомый', () => {
    expect([...currencyByRef]).toEqual([[RUB_REF, 'RUB']]);
    const invoice = normalizeOnecDocument('invoice', { Ref_Key: '250ece06-1566-11e9-1483-fa163e521143', DeletionMark: false,
      ВалютаДокумента_Key: RUB_REF, ОплатаДо: '2019-01-20T00:00:00' }, { currencyByRef });
    expect(invoice).toMatchObject({ currency: 'RUB', dueAt: '2019-01-20' });
  });
});

describe('поступления 1С', () => {
  it('каждая строка расшифровки — отдельная оплата со своим договором и счётом', () => {
    const lines = normalizeOnecPayment(payment, { currencyByRef });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ kind: 'payment', externalId: 'c157faf0-1569-11e9-1483-fa163e521143:1', amount: '1000',
      currency: 'RUB', issuedAt: '2019-01-09', externalContractId: '0b928fee-1566-11e9-1483-fa163e521143' });
    expect(lines[0]!.payload).toMatchObject({ invoiceRef: '250ece06-1566-11e9-1483-fa163e521143' });
    expect(lines[1]).toMatchObject({ amount: '250.5' });
    expect(lines[1]!.payload).toMatchObject({ invoiceRef: null });
  });

  it('не принимает непроведённое или помеченное на удаление поступление', () => {
    expect(() => normalizeOnecPayment({ ...payment, Posted: false })).toThrow();
    expect(() => normalizeOnecPayment({ ...payment, DeletionMark: true })).toThrow();
  });
});
