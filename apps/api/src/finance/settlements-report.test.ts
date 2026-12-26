import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OnecInvoiceDocument } from '../integrations/onec.js';
import { calendarReport } from './settlements-report.js';

const { moneyFact, invoicesFact, archivedOnecInvoiceRefs, moneyPlanByMonth } = vi.hoisted(() => ({
  moneyFact: vi.fn(), invoicesFact: vi.fn(), archivedOnecInvoiceRefs: vi.fn(), moneyPlanByMonth: vi.fn(),
}));
vi.mock('./bdr-report.js', () => ({ localDay: () => '2027-02-01' }));
vi.mock('./money-fact.js', () => ({ moneyFact }));
vi.mock('./settlements-fact.js', () => ({ invoicesFact, debtsFact: () => ({ snapshot: { settlements: {} }, error: null }) }));
vi.mock('./money-plan.js', () => ({ moneyPlanByMonth }));
vi.mock('../document-workflows/invoice-archive.js', () => ({ archivedOnecInvoiceRefs }));

const invoice: OnecInvoiceDocument = {
  ref: 'IN', kind: 'customer', number: '1', date: '2027-01-30', dueDate: '2027-02-01', partyRef: null,
  posted: true, deleted: false, total: 28000, stages: [],
};
const records = {
  incomplete: false,
  snapshot: {
    fetchedAt: '2027-02-01T04:00:00Z',
    invoices: [
      { doc: invoice, rest: 28000 },
      { doc: { ...invoice, ref: 'out', kind: 'supplier', total: 9000 }, rest: 9000 },
    ],
  },
  titles: new Map(), error: null,
};
const money = {
  balances: [{ amount: 100 }], months: [{ key: '2027-02', movements: [] }],
  reference: { items: new Map([['a', { title: 'Поступления' }]]), scenarios: [] }, error: null,
};
beforeEach(() => {
  moneyFact.mockResolvedValue(money);
  invoicesFact.mockResolvedValue(records);
  archivedOnecInvoiceRefs.mockResolvedValue(new Set());
  moneyPlanByMonth.mockResolvedValue(new Map([['2027-02', { income: 28000, outcome: null }]]));
});

describe('календарь по данным УНФ и списку архивных счетов', () => {
  it('после архивации поступления показывает разрыв независимо от плана', async () => {
    const before = await calendarReport(1, 13, false);
    expect(before.firstDeficit).toBeNull();
    expect(before.weeks[3]).toMatchObject({ closing: 19100, closingWithUsual: 19100 });
    archivedOnecInvoiceRefs.mockResolvedValueOnce(new Set(['in']));
    const after = await calendarReport(1, 13, true);
    expect(after.firstDeficit).toMatchObject({ day: '2027-02-01', amount: 8900 });
    expect(after.items.map((i) => i.ref)).toEqual(['out']);
    expect(after.weeks[3]).toMatchObject({ closing: -8900, closingWithUsual: 19100 });
  });

  it('отличает неполные остатки от подтверждённого нуля', async () => {
    for (const balances of [null, [], [{ amount: 100 }, { amount: null }]]) {
      moneyFact.mockResolvedValueOnce({ ...money, balances });
      const r = await calendarReport(1, 13, false);
      expect(r).toMatchObject({ opening: null, firstDeficit: null, deficitUnavailable: 'opening' });
      expect(r.weeks[0]).toMatchObject({ closing: null, closingWithUsual: null });
    }
    moneyFact.mockResolvedValueOnce({ ...money, balances: [{ amount: 0 }] });
    expect(await calendarReport(1, 13, false)).toMatchObject({ opening: 0, deficitUnavailable: null });
  });

  it('не вычитает из плана возможный перевод при частичном справочнике статей ДДС', async () => {
    moneyPlanByMonth.mockResolvedValue(new Map([['2027-02', { income: 38000, outcome: null }]]));
    const movement = { itemRef: 'transfer', scenarioRef: null, income: 10000, outcome: 10000 };
    const months = [
      { key: '2027-01', movements: [{ ...movement, itemRef: 'a', income: 3100, outcome: 0 }] },
      { key: '2027-02', movements: [movement] },
    ];
    moneyFact.mockResolvedValueOnce({ ...money, months });
    const incomplete = await calendarReport(1, 4, false);
    expect(incomplete.planCoverage[0]).toMatchObject({ actual: null, remaining: null, open: 28000 });
    expect(incomplete.error).toContain('статей ДДС');
    expect(incomplete.usual?.income.weekly).toBe(700);
    expect(incomplete.weeks[0]?.closing).toBe(19100);

    const items = new Map([...money.reference.items, ['transfer', { title: 'Перемещение денег' }]]);
    moneyFact.mockResolvedValueOnce({ ...money, months, reference: { ...money.reference, items } });
    const refreshed = await calendarReport(1, 4, true);
    expect(refreshed.planCoverage[0]).toMatchObject({ actual: 0, remaining: 10000, open: 28000 });
    expect(refreshed.error).toBeNull();
  });

  it('отделяет пропавшую статью в истории от платежа без статьи в текущем месяце', async () => {
    moneyFact.mockResolvedValueOnce({ ...money, months: [
      { key: '2026-12', movements: [{ itemRef: 'missing', scenarioRef: null, income: 90000, outcome: 90000 }] },
      { key: '2027-01', movements: [{ itemRef: 'a', scenarioRef: null, income: 3100, outcome: 0 }] },
      { key: '2027-02', movements: [{ itemRef: null, scenarioRef: null, income: 2000, outcome: 0 }] },
    ] });
    const r = await calendarReport(1, 4, false);
    expect(r.planCoverage[0]?.actual).toBe(2000);
    expect(r.usual?.months).toEqual(['2027-01']);
    expect(r.usual?.income.weekly).toBe(700);
    expect(r.error).toContain('2026-12');
  });

  it('пропавшая статья планового движения не отключает подтверждённый факт', async () => {
    moneyFact.mockResolvedValueOnce({
      ...money,
      reference: { ...money.reference, scenarios: [{ ref: 'fact', title: 'Факт' }, { ref: 'plan', title: 'План' }] },
      months: [{ key: '2027-02', movements: [
        { itemRef: 'missing', scenarioRef: 'plan', income: 90000, outcome: 0 },
        { itemRef: 'a', scenarioRef: 'fact', income: 450, outcome: 0 },
      ] }],
    });
    const r = await calendarReport(1, 4, false);
    expect(r.planCoverage[0]?.actual).toBe(450);
    expect(r.error).toBeNull();
  });

  it('отключает расчёт при сбое загрузки счетов и сохраняет его при сбое плана', async () => {
    archivedOnecInvoiceRefs.mockResolvedValue(new Set(['in']));
    invoicesFact.mockResolvedValueOnce({ ...records, incomplete: true, error: 'Ошибка загрузки счетов' });
    const partial = await calendarReport(1, 13, false);
    expect(partial).toMatchObject({ firstDeficit: null, deficitUnavailable: 'invoices' });
    expect(partial.planCoverage[0]).toMatchObject({ open: null, remaining: null, included: null });
    expect(partial.weeks[0]).toMatchObject({ closing: null, closingWithUsual: null, usualIncome: 0 });
    invoicesFact.mockResolvedValueOnce({ ...records, error: 'Нет названий' });
    const titlesOnly = await calendarReport(1, 13, false);
    expect(titlesOnly.error).toContain('Нет названий');
    expect(titlesOnly.weeks[0]?.closing).toBe(-8900);
    moneyPlanByMonth.mockRejectedValueOnce(new Error('Ошибка плана'));
    expect(await calendarReport(1, 13, false)).toMatchObject({ firstDeficit: { amount: 8900 }, deficitUnavailable: null });
  });

  it('схлопывает дубли и переводит английскую ошибку ненастроенной 1С в одно сообщение (W4-01)', async () => {
    const raw = 'Подключение к 1С не настроено: 1C connection is not assigned to this account';
    invoicesFact.mockResolvedValueOnce({ ...records, incomplete: true, error: raw });
    moneyFact.mockResolvedValueOnce({ ...money, error: raw });
    const r = await calendarReport(1, 13, false);
    expect(r.error).toBe('Подключение к 1С не настроено');
  });
});
