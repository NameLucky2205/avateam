import { describe, expect, it } from 'vitest';
import { fieldSourceOf, signerWarnings, type SourceContext } from '../field-sources.js';

const CTX: SourceContext = { recordId: 60851, counterpartyId: 60846, contactId: 60848, ourParty: { id: 60854, title: 'ООО «Наша»' } };

describe('откуда значение поля договора и куда идти заполнять', () => {
  it('реквизиты нашей стороны — из карточки нашей организации, со ссылкой на неё (GitLab #122)', () => {
    expect(fieldSourceOf('our.ogrn', CTX)).toEqual({
      source: 'Карточка нашей организации «ООО «Наша»» (#60854)', link: { kind: 'record', id: 60854 },
    });
  });

  it('наша организация не выбрана — ведём в настройки и говорим, что там сделать (GitLab #120)', () => {
    const { source, link } = fieldSourceOf('our.inn', { ...CTX, ourParty: null });
    expect(source).toBe('Настройки → Шаблоны документов → Договоры Word → Наша сторона: выберите карточку нашей организации');
    expect(link).toEqual({ kind: 'settings' });
  });

  it('карточка нашей организации не видна формирующему — номер есть, названия нет', () => {
    expect(fieldSourceOf('our.inn', { ...CTX, ourParty: { id: 60854, title: null } }).source).toBe('Карточка нашей организации (#60854)');
  });

  it('условия оплаты — из дела Документооборота, ссылка на дело (GitLab #123)', () => {
    expect(fieldSourceOf('contract.payment_terms', CTX)).toEqual({
      source: 'Документооборот → дело #60851 → «Деньги» → «Изменить сумму и условия»', link: { kind: 'case', id: 60851 },
    });
  });

  it('город, НДС и номер — настройки шаблонов', () => {
    for (const key of ['doc.city', 'contract.vat_text', 'doc.number']) expect(fieldSourceOf(key, CTX).link).toEqual({ kind: 'settings' });
  });

  it('реквизиты клиента — его карточка; без контрагента — выбрать его в договоре', () => {
    expect(fieldSourceOf('party.inn', CTX)).toEqual({ source: 'Карточка контрагента (#60846)', link: { kind: 'record', id: 60846 } });
    expect(fieldSourceOf('party.inn', { ...CTX, counterpartyId: null }).link).toEqual({ kind: 'record', id: 60851 });
  });

  it('поля договора — карточка записи; дата документа ссылки не имеет', () => {
    expect(fieldSourceOf('contract.subject', CTX)).toEqual({ source: 'Карточка договора', link: { kind: 'record', id: 60851 } });
    expect(fieldSourceOf('doc.date', CTX).link).toBeNull();
    expect(fieldSourceOf('contact.email', CTX).link).toEqual({ kind: 'record', id: 60848 });
    expect(fieldSourceOf('contact.email', { ...CTX, contactId: null }).link).toBeNull();
  });
});

describe('подписант, совпадающий с названием (GitLab #120, #124)', () => {
  const used = new Set(['party.signer', 'our.signer']);

  it('«в лице Demo Org» — предупреждение про карточку контрагента', () => {
    const values = new Map([['party.name', 'Demo Org'], ['party.signer', 'Demo Org']]);
    const [warning] = signerWarnings(values, used);
    expect(warning).toContain('«Подписант контрагента» совпадает с названием организации');
    expect(warning).toContain('в лице Demo Org');
    expect(signerWarnings(values, used)).toHaveLength(1);
  });

  it('совпадение с полным наименованием тоже ловится, регистр не важен', () => {
    const values = new Map([['our.legal_name', 'ООО «Наша»'], ['our.signer', 'ооо «наша»']]);
    expect(signerWarnings(values, used)[0]).toContain('нашей организации');
  });

  it('нормальный подписант и шаблон без поля подписанта — без предупреждений', () => {
    expect(signerWarnings(new Map([['party.name', 'ООО «Ромашка»'], ['party.signer', 'директора Иванова И. И.']]), used)).toEqual([]);
    expect(signerWarnings(new Map([['party.name', 'X'], ['party.signer', 'X']]), new Set())).toEqual([]);
  });
});
