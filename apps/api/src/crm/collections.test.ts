import { describe, expect, it } from 'vitest';
import { remainingReceivable, receivableAge, receivableAgeBucket, type WorkflowHomeInvoice } from '@avateam/shared';
import { reportInvoices, agingSummary, nextCollectionStage, collectionLetter } from './collections.js';
const invoice = (id: number, extra: Partial<WorkflowHomeInvoice> = {}): WorkflowHomeInvoice => ({ id, number: String(id), issuedAt: '2026-01-01', dueAt: '2026-10-01', amount: 1000, paid: 0, currency: 'RUB', partyId: 1, caseId: 1, onecContract: null, ...extra });
describe('взыскание и старение дебиторки (#60758)', () => {
  it('сохраняет порядок шагов и отвергает повторный или пропущенный переход', () => {
    expect(nextCollectionStage('none', 'reminder')).toBe('reminder');
    expect(nextCollectionStage('reminder', 'claim')).toBe('claim');
    expect(nextCollectionStage('claim', 'court')).toBe('court');
    expect(() => nextCollectionStage('none', 'court')).toThrow();
    expect(() => nextCollectionStage('claim', 'claim')).toThrow();
  });
  it('вычитает списание отдельно от фактической оплаты и не подменяет неизвестное нулём', () => {
    expect(remainingReceivable(1000, 200, 800)).toBe(0);
    expect(remainingReceivable(1000, null, 800)).toBeNull();
    expect(remainingReceivable(1000, 1200, 0)).toBe(0);
  });
  it('точно разделяет границы корзин и календарные дни', () => {
    expect([-1,0,30,31,60,61,90,91].map(receivableAgeBucket)).toEqual(['notDue','0–30','0–30','31–60','31–60','61–90','61–90','90+']);
    expect(receivableAge('2026-10-01', '2026-10-31')).toBe(30);
  });
  it('не складывает валюты и отделяет неизвестные, старые и списанные суммы', () => {
    const result = agingSummary([
      invoice(1), invoice(2, { currency: 'USD', amount: 100 }),
      invoice(3, { amount: null }), invoice(4, { ownerClosed: true, amount: 500 }),
      invoice(5, { writtenOffAmount: 800, paid: 200 }),
    ], '2026-10-31');
    expect(result.find(group => group.currency === 'RUB')).toMatchObject({ buckets: { '0–30': 1000 }, unknown: 1, reconcile: 500, writtenOff: 800 });
    expect(result.find(group => group.currency === 'USD')).toMatchObject({ buckets: { '0–30': 100 } });
  });
  it('готовит редактируемый текст обращения с фактическим остатком', () => {
    const letter = collectionLetter('claim', '17/26', 1250, 'RUB');
    expect(letter.subject).toContain('Претензия'); expect(letter.text).toContain('17/26'); expect(letter.text).toContain('RUB');
  });
});

describe('старение по ответственным', () => {
  const anna = { id: 11, name: 'Анна' };
  const boris = { id: 12, name: 'Борис' };
  it('показывает прямого исполнителя и не удваивает общий счёт нескольких сделок', () => {
    const rows = reportInvoices([invoice(1), invoice(2, { caseId: 20 }), invoice(3, { caseId: null })], [
      { id: 1, assignees: [anna] },
      { id: 6, assignees: [boris], moneyOfContracts: [1, 20] },
      { id: 7, assignees: [anna], moneyOfContracts: [20] },
    ]);
    expect(rows.map(row => row.responsible)).toEqual([anna, 'multiple', null]);
    expect(rows.map(row => row.openCaseId)).toEqual([1, null, null]);
    expect(agingSummary(rows, '2026-10-31')[0]?.buckets['0–30']).toBe(3000);
  });
  it('различает совпадающие имена, одинакового исполнителя в смежных сделках и пустые назначения', () => {
    const rows = reportInvoices([invoice(1), invoice(2, { caseId: 2 }), invoice(3, { caseId: 3 }), invoice(4, { caseId: 4 })], [
      { id: 1, assignees: [] }, { id: 2, assignees: [anna, { ...boris, name: anna.name }] },
      { id: 5, assignees: [anna], moneyOfContracts: [1, 3] },
      { id: 6, assignees: [anna], moneyOfContracts: [3] },
    ]);
    expect(rows.map(row => row.responsible)).toEqual([anna, 'multiple', anna, null]);
    expect(rows.map(row => row.openCaseId)).toEqual([1, 2, null, null]);
  });
  it('суммирует в копейках, отделяет срок сегодня, старые, неизвестные и списанные суммы', () => {
    const rows = [
      invoice(1, { currency: ' usd ', amount: 1.1 }), invoice(2, { currency: 'USD', amount: 2.2 }),
      invoice(3, { currency: 'USD', dueAt: '2026-10-31', amount: 55 }),
      invoice(4, { currency: 'USD', dueAt: null }), invoice(5, { currency: 'USD', ownerClosed: true }),
      invoice(6, { currency: 'USD', writtenOffAmount: 1000 }), invoice(7, { currency: '   ', amount: 123 }),
    ];
    const totals = agingSummary(rows, '2026-10-31');
    expect(totals).toHaveLength(2);
    expect(totals[0]).toMatchObject({ currency: 'USD', buckets: { '0–30': 58.3 }, unknown: 1, reconcile: 1000, writtenOff: 1000 });
    expect(totals[1]).toMatchObject({ currency: 'Не указана', buckets: { '0–30': 123 } });
  });
});
