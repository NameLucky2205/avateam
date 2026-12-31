import { describe, expect, it } from 'vitest';
import { TEMPLATE_FIELDS } from '@avateam/shared';
import { detectHiddenFields, missingFields, redactHiddenValues, templateFieldValues, type TemplateSource } from '../field-values.js';

const NBSP = ' ';

function source(overrides: Partial<TemplateSource> = {}): TemplateSource {
  return {
    doc: { number: 'У-015/26', edition: 2, date: '2026-10-12', city: 'Москва' },
    contract: {
      title: 'Сопровождение 1С', kind: 'Услуги', subject: 'сопровождение программ 1С', paymentTerms: 'предоплата',
      amount: '120000.00', monthly: 10000, currency: 'RUB', vatRate: 22,
      startDate: '2026-11-01', endDate: '2027-10-31', dueDate: null,
    },
    party: { title: 'ООО «Ромашка»', data: { inn: '7701234567', kpp: '', bank_corr: '30101810400000000225', address: 'г. Москва' } },
    contact: { title: 'Петрова Анна', data: { email: 'petrova@romashka.ru' } },
    manager: { name: 'Сидоров Пётр', email: 'sidorov@example.ru' },
    our: { title: 'ООО «Наша»', data: { inn: '7700000000', signer: 'генерального директора Сидорова П. А.' } },
    ...overrides,
  };
}

/**
 * Значения полей считаются из обычных данных карточек одной чистой функцией:
 * то же самое увидит человек в таблице предпросмотра и получит в договоре.
 */
describe('значения полей шаблона', () => {
  it('дают значение каждому полю каталога — известное или null', () => {
    const values = templateFieldValues(source());
    for (const field of TEMPLATE_FIELDS) expect(values.has(field.key)).toBe(true);
  });

  it('дата и номер документа — в русских форматах', () => {
    const values = templateFieldValues(source());
    expect(values.get('doc.number')).toBe('У-015/26');
    expect(values.get('doc.edition')).toBe('2');
    expect(values.get('doc.date')).toBe('12.10.2026');
    expect(values.get('doc.date_text')).toBe('12 октября 2026 г.');
    expect(values.get('doc.date_quoted')).toBe('«12» октября 2026 г.');
    expect(values.get('contract.start_date_text')).toBe('1 ноября 2026 г.');
    expect(values.get('contract.due_date')).toBeNull();
  });

  it('сумма — цифрами, прописью и с НДС по ставке из настроек', () => {
    const values = templateFieldValues(source());
    expect(values.get('contract.amount')).toBe(`120${NBSP}000,00`);
    expect(values.get('contract.amount_words')).toBe('сто двадцать тысяч рублей 00 копеек');
    expect(values.get('contract.amount_full')).toBe(`120${NBSP}000,00 (сто двадцать тысяч) рублей 00 копеек`);
    expect(values.get('contract.vat_text')).toBe(`в том числе НДС 22${NBSP}% — 21${NBSP}639,34 руб.`);
    expect(values.get('contract.monthly_words')).toBe('десять тысяч рублей 00 копеек');
    const usd = templateFieldValues(source({ contract: { ...source().contract, currency: 'USD' } }));
    expect(usd.get('contract.vat_text')).toBe(`в том числе НДС 22${NBSP}% — 21${NBSP}639,34 долл. США`);
  });

  it('без суммы нет ни цифр, ни прописи, ни НДС; «без НДС» пишется и без суммы', () => {
    const empty = templateFieldValues(source({ contract: { ...source().contract, amount: null } }));
    expect(empty.get('contract.amount')).toBeNull();
    expect(empty.get('contract.amount_words')).toBeNull();
    expect(empty.get('contract.vat_text')).toBeNull();
    const noVat = templateFieldValues(source({ contract: { ...source().contract, amount: null, vatRate: null } }));
    expect(noVat.get('contract.vat_text')).toBe('НДС не облагается');
    const notSet = templateFieldValues(source({ contract: { ...source().contract, vatRate: undefined } }));
    expect(notSet.get('contract.vat_text')).toBeNull();
  });

  it('реквизиты берутся из карточек сторон, пустая строка — это «нет значения»', () => {
    const values = templateFieldValues(source());
    expect(values.get('party.name')).toBe('ООО «Ромашка»');
    expect(values.get('party.inn')).toBe('7701234567');
    expect(values.get('party.kpp')).toBeNull();
    expect(values.get('party.bank_corr')).toBe('30101810400000000225');
    expect(values.get('party.legal_address')).toBe('г. Москва');
    expect(values.get('our.signer')).toBe('генерального директора Сидорова П. А.');
    expect(values.get('contact.name')).toBe('Петрова Анна');
    expect(values.get('manager.email')).toBe('sidorov@example.ru');
  });

  it('нет контрагента — все его поля пусты, без падения', () => {
    const values = templateFieldValues(source({ party: null, contact: null, manager: null, our: null }));
    expect(values.get('party.inn')).toBeNull();
    expect(values.get('contact.email')).toBeNull();
    expect(values.get('our.name')).toBeNull();
  });

  it('объект или массив в данных карточки не превращается в «[object Object]»', () => {
    const values = templateFieldValues(source({ party: { title: 'ООО', data: { inn: { x: 1 }, phone: ['1', '2'] } } }));
    expect(values.get('party.inn')).toBeNull();
    expect(values.get('party.phone')).toBeNull();
  });
});

describe('незаполненные обязательные поля', () => {
  it('перечисляются русскими названиями, необязательные не мешают', () => {
    const values = templateFieldValues(source());
    expect(missingFields([
      { key: 'party.inn', optional: false },
      { key: 'party.kpp', optional: false },
      { key: 'party.ogrn', optional: true },
      { key: 'contract.due_date', optional: false },
    ], values)).toEqual([
      { key: 'party.kpp', label: 'КПП контрагента' },
      { key: 'contract.due_date', label: 'Срок исполнения' },
    ]);
  });
});

// GitLab #124: необязательные реквизиты оставляли «КПП , ОГРН , р/с  в , БИК , к/с .».
describe('реквизиты одной строкой', () => {
  it('в строку попадают только заполненные реквизиты', () => {
    const values = templateFieldValues(source());
    expect(values.get('party.requisites')).toBe('ИНН 7701234567, адрес: г. Москва, к/с 30101810400000000225');
    expect(values.get('our.requisites')).toBe('ИНН 7700000000');
  });

  it('счёт без банка и банк без счёта — без висящего «в»', () => {
    const one = templateFieldValues(source({ party: { title: 'X', data: { bank_account: '40702810000000000001' } } }));
    expect(one.get('party.requisites')).toBe('р/с 40702810000000000001');
    const other = templateFieldValues(source({ party: { title: 'X', data: { bank_name: 'ПАО Банк' } } }));
    expect(other.get('party.requisites')).toBe('банк: ПАО Банк');
  });

  it('пустая карточка — «не заполнено», а не пустая строка', () => {
    expect(templateFieldValues(source({ party: { title: 'X', data: {} } })).get('party.requisites')).toBeNull();
  });
});

describe('#719 · скрытые правами поля контрагента и нашей стороны', () => {
  it('помечает party.requisites скрытым и очищает его, если скрыт расчётный счёт, а ИНН виден', () => {
    const full = source({
      party: { title: 'ООО «Ромашка»', data: { inn: '7701234567', bank_account: '40702810000000000001' } },
    });
    const visible = source({
      party: { title: 'ООО «Ромашка»', data: { inn: '7701234567' } },
    });
    const rawValues = templateFieldValues(visible);
    const everything = templateFieldValues(full);
    const hidden = detectHiddenFields(visible, full, rawValues, everything);
    const redacted = redactHiddenValues(rawValues, hidden);

    expect(hidden.has('party.bank_account')).toBe(true);
    expect(hidden.has('party.requisites')).toBe(true);
    expect(hidden.has('party.inn')).toBe(false);
    expect(redacted.get('party.requisites')).toBeNull();
    expect(redacted.get('party.inn')).toBe('7701234567');
  });

  it('при скрытом юридическом адресе не подменяет его фактическим address (разным или совпадающим)', () => {
    for (const actualAddress of ['г. Якутск, ул. Фактическая, 2', 'г. Москва, ул. Юридическая, 1']) {
      const full = source({
        party: { title: 'ООО «Ромашка»', data: { inn: '7701234567', legal_address: 'г. Москва, ул. Юридическая, 1', address: actualAddress } },
      });
      const visible = source({
        party: { title: 'ООО «Ромашка»', data: { inn: '7701234567', address: actualAddress } },
      });
      const rawValues = templateFieldValues(visible);
      const everything = templateFieldValues(full);
      const hidden = detectHiddenFields(visible, full, rawValues, everything);
      const redacted = redactHiddenValues(rawValues, hidden);

      expect(hidden.has('party.legal_address')).toBe(true);
      expect(hidden.has('party.requisites')).toBe(true);
      expect(redacted.get('party.legal_address')).toBeNull();
      expect(redacted.get('party.requisites')).toBeNull();
    }
  });

  it('аналогично защищает our.requisites и our.legal_address при скрытых полях нашей организации', () => {
    const full = source({
      our: { title: 'ООО «Наша»', data: { inn: '7700000000', bank_account: '40702810999999999999', legal_address: 'г. Москва, Юр.', address: 'г. Якутск, Факт.' } },
    });
    const visible = source({
      our: { title: 'ООО «Наша»', data: { inn: '7700000000', address: 'г. Якутск, Факт.' } },
    });
    const rawValues = templateFieldValues(visible);
    const everything = templateFieldValues(full);
    const hidden = detectHiddenFields(visible, full, rawValues, everything);
    const redacted = redactHiddenValues(rawValues, hidden);

    expect(hidden.has('our.bank_account')).toBe(true);
    expect(hidden.has('our.legal_address')).toBe(true);
    expect(hidden.has('our.requisites')).toBe(true);
    expect(redacted.get('our.legal_address')).toBeNull();
    expect(redacted.get('our.requisites')).toBeNull();
  });

  it('когда юридический адрес действительно не заполнен в полной карточке, запасной address работает без ложного скрытия', () => {
    const full = source({ party: { title: 'ООО «Ромашка»', data: { inn: '7701234567', address: 'г. Москва' } } });
    const rawValues = templateFieldValues(full);
    const hidden = detectHiddenFields(full, full, rawValues, rawValues);

    expect(hidden.size).toBe(0);
    expect(rawValues.get('party.legal_address')).toBe('г. Москва');
  });
});
