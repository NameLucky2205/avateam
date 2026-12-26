import { describe, expect, it } from 'vitest';
import { ONEC_LEGACY_INVOICE_NOTE, closeDebtWarning, innDuplicateGroups, isIssuedInvoice, isLegacyOnecInvoice, reconcileBalances, unpaidAmount } from './document-workflows';

describe('выставленный счёт', () => {
  it('черновик 1С, отменённый, удалённый и пропавший из выгрузки счёт клиенту не выставлен', () => {
    expect(['posted', 'source_record', 'unknown'].map(isIssuedInvoice)).toEqual([true, true, true]);
    expect(['draft', 'cancelled', 'deleted', 'not_in_latest_sync'].map(isIssuedInvoice)).toEqual([false, false, false, false]);
  });
});

describe('счёт 1С до 2023 года без договора ERP', () => {
  it('выставлен до 01.01.2023 и не привязан к карточке — «сверить с 1С»', () => {
    expect(isLegacyOnecInvoice({ issuedAt: '2019-03-01', caseId: null })).toBe(true);
    expect(isLegacyOnecInvoice({ issuedAt: '2022-12-31', caseId: null })).toBe(true);
  });
  it('с 01.01.2023, с договором ERP или без даты — обычный счёт', () => {
    expect(isLegacyOnecInvoice({ issuedAt: '2023-01-01', caseId: null })).toBe(false);
    expect(isLegacyOnecInvoice({ issuedAt: '2020-05-01', caseId: 13694 })).toBe(false);
    expect(isLegacyOnecInvoice({ issuedAt: null, caseId: null })).toBe(false);
  });
  it('пояснение называет год порога', () => {
    expect(ONEC_LEGACY_INVOICE_NOTE).toBe('счёт до 2023 года без договора в ERP — оплачен или списан, знает 1С');
  });
});

describe('долг при закрытии карточки', () => {
  it('выставлено больше, чем оплачено, — остаток', () => {
    expect(unpaidAmount({ invoicedAmount: 1000, paidAmount: 400.5 })).toBe(599.5);
  });
  it('оплачено полностью, переплата или нет данных — долга нет', () => {
    expect(unpaidAmount({ invoicedAmount: 1000, paidAmount: 1000 })).toBeNull();
    expect(unpaidAmount({ invoicedAmount: 1000, paidAmount: 1200 })).toBeNull();
    expect(unpaidAmount({ invoicedAmount: null, paidAmount: 0 })).toBeNull();
    expect(unpaidAmount({ invoicedAmount: 1000, paidAmount: null })).toBeNull();
  });
  it('текст называет сумму и валюту', () => {
    expect(closeDebtWarning({ invoicedAmount: 15000, paidAmount: 5000, currency: 'RUB' })).toMatch(/^По счетам не оплачено 10\s000 ₽\. Закрыть всё равно\?$/);
    expect(closeDebtWarning({ invoicedAmount: 10, paidAmount: 10, currency: 'RUB' })).toBeNull();
  });
});

describe('дубли ИНН', () => {
  const card = (id: number, inn: string, title: string, references = 0, kpp: string | null = '770001001') =>
    ({ id, inn, title, kpp, references, createdAt: '2026-01-01T00:00:00Z' });

  it('одиночные карточки — не дубли', () => {
    expect(innDuplicateGroups([card(1, '7700000016', 'А'), card(2, '7700000023', 'Б')])).toEqual([]);
  });
  it('оставляем карточку, на которую больше всего ссылок', () => {
    const [group] = innDuplicateGroups([card(3081, '7700000016', 'ЦРБ', 1), card(5376, '7700000016', 'ЦРБ', 0)]);
    expect(group).toMatchObject({ inn: '7700000016', suggestedTargetId: 3081, kppConflict: false });
  });
  it('при равных ссылках — карточку с кодом клиента, затем старейшую', () => {
    expect(innDuplicateGroups([card(10, '1', 'ГБУ ЦРБ'), card(20, '1', 'A0001 ГБУ ЦРБ')])[0]!.suggestedTargetId).toBe(20);
    expect(innDuplicateGroups([card(20, '1', 'МБОУ'), card(10, '1', 'МБОУ СОШ')])[0]!.suggestedTargetId).toBe(10);
  });
  it('разные КПП — помечаем: возможно, филиалы', () => {
    expect(innDuplicateGroups([card(1, '1', 'А', 0, '770001001'), card(2, '1', 'А', 0, '770101001')])[0]!.kppConflict).toBe(true);
    expect(innDuplicateGroups([card(1, '1', 'А', 0, '770001001'), card(2, '1', 'А', 0, null)])[0]!.kppConflict).toBe(false);
  });
});

describe('сверка долга с 1С', () => {
  const side = (inn: string, erpInvoiced: number, erpPaid: number, onecDebt: number, onecAdvance: number) =>
    ({ inn, partyId: null, title: null, erpInvoiced, erpPaid, onecDebt, onecAdvance });

  it('совпавшие (до рубля) не показываем, но считаем', () => {
    const result = reconcileBalances([side('1', 1000, 400, 800, -200.4), side('2', 500, 0, 0, 0)], null);
    expect(result.matched).toBe(1);
    expect(result.rows.map(row => row.inn)).toEqual(['2']);
    expect(result.rows[0]).toMatchObject({ erpDebt: 500, onecBalance: 0, difference: 500 });
  });
  it('аванс 1С уменьшает сальдо; крупные расхождения — первыми', () => {
    const result = reconcileBalances([side('a', 100, 0, 0, 0), side('b', 0, 0, 0, -3000)], '2026-10-14T10:00:00Z');
    expect(result.rows.map(row => [row.inn, row.difference])).toEqual([['b', 3000], ['a', 100]]);
    expect(result.totals).toEqual({ erpDebt: 100, onecBalance: -3000, difference: 3100 });
  });
});
