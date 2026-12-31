import { describe, expect, it } from 'vitest';
import type { WorkflowHome, WorkflowHomeCase, WorkflowHomeInvoice } from './document-workflows';
import {
  buildWorkflowHomeCsv, buildWorkflowHomePage, selectWorkflowHomeRows, workflowHomeExportSchema,
  workflowHomeNeighbors, workflowHomeQuerySchema,
} from './workflow-home-query';

const today = '2026-11-09';
const caseOf = (id: number, patch: Partial<WorkflowHomeCase> = {}): WorkflowHomeCase => ({
  id, kind: 'contract', title: `Договор ${id}`, stage: 'active', stageName: 'В работе', stageColor: '#000', stageActive: true,
  partyId: id === 1 ? 10 : 11, assignees: [{ id: 7, name: 'Анна Петрова' }], amount: id * 100, amountFromField: false,
  currency: 'RUB', contractKind: 'Поставка', invoiced: 0, paid: null, unallocated: null, debt: null, invoiceCount: 0,
  plannedDueAt: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z', ...patch,
});
const invoiceOf = (id: number, patch: Partial<WorkflowHomeInvoice> = {}): WorkflowHomeInvoice => ({
  id, number: String(id), amount: 100, paid: 0, currency: 'RUB', partyId: 10, caseId: 1,
  issuedAt: '2026-11-01', dueAt: '2026-11-20', onecContract: null, ...patch,
});
const snapshot = (cases: WorkflowHomeCase[] = [caseOf(1), caseOf(2), caseOf(3)], invoices: WorkflowHomeInvoice[] = []): WorkflowHome => ({
  cases, invoices,
  parties: [
    { id: 10, title: 'ООО Север', inn: '123', city: 'Якутск', region: 'Якутия', lat: 62, lon: 129 },
    { id: 11, title: 'ООО Юг', inn: '456', city: 'Мирный', region: 'Якутия', lat: 62.5, lon: 113.9 },
  ],
  stages: { deal: [], contract: [{ key: 'active', name: 'В работе', color: '#000', active: true }] },
  truncated: { deal: 0, contract: 0 }, limit: 0,
});
const query = (patch: Record<string, unknown> = {}) => workflowHomeQuerySchema.parse({ today, ...patch });

describe('bounded workflow query contract', () => {
  it('bounds pages/search/filters and requires a revision beyond the first page', () => {
    expect(() => query({ limit: 201 })).toThrow();
    expect(() => query({ search: 'x'.repeat(501) })).toThrow();
    expect(() => query({ filters: { arbitrary: 'x' } })).toThrow();
    expect(() => query({ offset: 1 })).toThrow();
    expect(query({ offset: 1, revision: 'a'.repeat(64) }).offset).toBe(1);
    expect(query({ filters: { due: 'm:2026-11', created: 'm:2026-10' } }).filters.due).toBe('m:2026-11');
    expect(query({ filters: { due: 'next' } }).filters.due).toBe('next');
  });

  it('does not allow foreign or repeated export columns', () => {
    expect(() => workflowHomeExportSchema.parse({ today, tab: 'invoices', columns: ['amount'] })).toThrow();
    expect(() => workflowHomeExportSchema.parse({ today, columns: ['cl', 'cl'] })).toThrow();
  });
});

describe('workflow pagination after complete projection', () => {
  it('keeps concentrated client/invoice groups complete without modifying input rows', () => {
    const count = 5001;
    const cases = Array.from({ length: count }, (_, index) => caseOf(index + 1, { partyId: 10, amount: 1 }));
    cases[0] = caseOf(1, { partyId: 10, amount: 1, invoiceCount: count, debt: count, invoiced: count, paid: 0 });
    const invoices = Array.from({ length: count }, (_, index) => invoiceOf(index + 1, { amount: 1, caseId: 1 }));
    const data = snapshot(cases, invoices);
    const page = buildWorkflowHomePage(data, query({ group: 'city', limit: 1 }), 7);
    expect(page.total).toBe(count);
    expect(page.groups[0]).toMatchObject({ count, sum: count, debt: count });
    expect(page.footTotals).toEqual({ sum: count, debt: count });
    expect(cases).toHaveLength(count);
    expect(invoices).toHaveLength(count);
    expect(invoices[0]!.paid).toBe(0);
  });

  it.each([[0, 100], [30, 20], [30, 0], [30, 100]])(
    'отличает оплату %i от списания %i при расчёте доли оплаченного', (paid, writtenOffAmount) => {
      const data = snapshot([caseOf(1, { invoiceCount: 1, invoiced: 100, paid, debt: Math.max(0, 100 - paid - writtenOffAmount) })],
        [invoiceOf(1, { paid, writtenOffAmount })]);
      const kpi = buildWorkflowHomePage(data, query(), 7).kpis.find(k => k.label === 'Ждём денег');
      expect(kpi?.sub).toContain(`оплачено ${paid}% выставленного`);
      expect(kpi?.sub?.includes('списано')).toBe(writtenOffAmount > 0);
      expect(kpi?.stack?.[0]?.part).toBeCloseTo(paid / 100);
    },
  );

  it('recognizes a written-off invoice of a related contract even when no debt remains', () => {
    const data = snapshot([caseOf(1, { kind: 'deal', invoiceCount: 1, debt: 0, moneyOfContracts: [2] })],
      [invoiceOf(1, { caseId: 2, paid: 0, writtenOffAmount: 100 })]);
    const page = buildWorkflowHomePage(data, query(), 7);
    expect(page.rows[0]).toMatchObject({ type: 'case', pay: 'written_off' });
  });

  it('does not reapply the old 2500-case or 4000-invoice caps to the complete source', () => {
    const data = snapshot(Array.from({ length: 2501 }, (_, index) => caseOf(index + 1)),
      Array.from({ length: 4001 }, (_, index) => invoiceOf(index + 1, { caseId: null })));
    const page = buildWorkflowHomePage(data, query({ tab: 'invoices', limit: 1 }), 7);
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBe(4001);
    expect(page.tabTotals.deal).toBe(2501);
    expect(page.footTotals.debt).toBe(400100);
  });

  it('keeps exact totals, KPIs, saved views and map data beyond the returned page', () => {
    const page = buildWorkflowHomePage(snapshot(), query({ limit: 1, mode: 'map', viewFilters: [{ id: 'mirny', filters: { city: 'Мирный' } }] }), 7);
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBe(3);
    expect(page.nextOffset).toBe(1);
    expect(page.tabCounts.deal).toBe(3);
    expect(page.footTotals).toEqual({ sum: 600, debt: 0 });
    expect(page.viewCounts.mirny).toBe(2);
    expect(page.cities.reduce((sum, city) => sum + city.n, 0)).toBe(3);
    expect(page.kpis[0]?.value).toContain('3');
    expect(page.dict).not.toHaveProperty('caseIds');
  });

  it('resolves natural-language search against the full authorized dictionary', () => {
    const page = buildWorkflowHomePage(snapshot(), query({ search: 'мирный', limit: 1 }), 7);
    expect(page.effectiveFilters).toEqual({ city: 'Мирный' });
    expect(page.total).toBe(2);
    expect(page.parsed?.understood).toContainEqual({ key: 'city', value: 'Мирный' });
  });

  it('self-excludes the city filter from city facets while preserving other filters', () => {
    const page = buildWorkflowHomePage(snapshot(), query({ filters: { city: 'Якутск' }, limit: 1 }), 7);
    expect(page.total).toBe(1);
    const options = page.facets.flatMap(group => group.options);
    expect(options.find(item => item.key === 'city' && item.value === 'Мирный')?.count).toBe(2);
    expect(options.find(item => item.key === 'city' && item.value === 'Якутск')?.count).toBe(1);
  });

  it('sorts equal keys deterministically and pages without duplicates', () => {
    const data = snapshot([caseOf(3), caseOf(1), caseOf(2)]);
    const first = buildWorkflowHomePage(data, query({ limit: 1 }), 7);
    const second = buildWorkflowHomePage(data, query({ limit: 1, offset: 1, revision: 'a'.repeat(64) }), 7);
    expect(first.rows[0]?.id).toBe(1);
    expect(second.rows[0]?.id).toBe(2);
  });

  it('counts every today column independently of its returned page', () => {
    const data = snapshot([caseOf(1, { plannedDueAt: '2026-11-08' })], [
      invoiceOf(1, { dueAt: '2026-10-01' }), invoiceOf(2, { dueAt: '2026-11-08' }), invoiceOf(3, { dueAt: '2026-11-10' }),
    ]);
    const page = buildWorkflowHomePage(data, query({ tab: 'today', limit: 1 }), 7);
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBe(4);
    expect(page.todayCounts).toEqual({ call: 1, overdue: 1, soon: 1, plan: 1 });
  });

  it('returns full group totals and positions, including the implicit orphan group', () => {
    const data = snapshot([], [invoiceOf(1, { caseId: null }), invoiceOf(2, { caseId: null, partyId: null, onecParty: { inn: '999', name: 'Нет в ERP' } }), invoiceOf(3, { caseId: null, partyId: null, onecParty: { inn: '998', name: 'Нет в ERP' } })]);
    const page = buildWorkflowHomePage(data, query({ tab: 'invoices', limit: 1 }), 7);
    expect(page.rows).toHaveLength(1);
    expect(page.groups).toEqual([{ key: 'Клиента нет в ERP', count: 2, startIndex: 1, sum: 200, debt: 200, nouns: ['счёт', 'счёта', 'счетов'] }]);
    expect(page.orphanSummary?.invoices).toBe(2);
  });

  it('does not double-count debt of a contract already included in a deal', () => {
    const data = snapshot([
      caseOf(1, { kind: 'deal', amount: 100, invoiced: 100, debt: 50, paid: 50, invoiceCount: 1, moneyOfContracts: [2] }),
      caseOf(2, { amount: 100, invoiced: 100, debt: 50, paid: 50, invoiceCount: 1 }),
    ], [invoiceOf(10, { caseId: 2, paid: 50 })]);
    const page = buildWorkflowHomePage(data, query({ limit: 1 }), 7);
    expect(page.footTotals).toEqual({ sum: 200, debt: 50 });
    expect(page.total).toBe(2);
  });

  it('один договор двух сделок даёт один долг в общей сумме, группе, на карте и в фильтре', () => {
    const data = snapshot([
      ...[1, 2].map(id => caseOf(id, { partyId: 10, kind: 'deal', invoiceCount: 1, invoiced: 100, debt: 50, moneyOfContracts: [3] })),
      caseOf(3, { partyId: 10, invoiceCount: 1, invoiced: 100, debt: 50 }),
    ], [invoiceOf(20, { caseId: 3, paid: 50, dueAt: '2026-10-01' })]);
    for (const filters of [{}, { kind: 'deal' }, { kind: 'contract' }]) {
      const page = buildWorkflowHomePage(data, query({ limit: 1, group: 'city', filters, mode: 'map' }), 7);
      expect(page.footTotals.debt).toBe(50);
      expect(page.groups[0]?.debt).toBe(50);
      expect(page.cities[0]?.debt).toBe(50);
      expect(page.kpis.slice(1, 3).map(tile => tile.value)).toEqual(['50 ₽', '50 ₽']);
    }
  });

  it('отдельные валюты и общая связь со сделкой не смешивают долги и просрочку', () => {
    const data = snapshot([
      caseOf(1, { kind: 'deal', invoiceCount: 2, moneyOfContracts: [2] }),
      caseOf(2, { currency: 'USD', amount: 125, invoiceCount: 1, invoiced: 100, debt: 50 }),
    ], [invoiceOf(20, { caseId: 2, currency: 'USD', paid: 50, dueAt: '2026-10-01' }),
        invoiceOf(21, { caseId: 1, currency: 'RUB', paid: 99.5, dueAt: '2026-11-15' })]);
    for (const tab of ['deal', 'invoices']) {
      const page = buildWorkflowHomePage(data, query({ tab, limit: 1 }), 7);
      expect(page.footTotals.debt).toBe(0.5);
      expect(page.footTotals.currencies).toContainEqual(expect.objectContaining({ currency: 'USD', debt: 50 }));
      expect(page.kpis[tab === 'deal' ? 1 : 0]?.value).toContain('50 USD');
      expect(page.kpis[tab === 'deal' ? 1 : 0]?.value).toContain('0,5 ₽');
      expect(page.kpis[2]?.value).toBe('50 USD');
      if (tab === 'deal') expect(page.kpis[3]?.sub).toContain('125 USD');
    }
  });

  it('exports all matching rows independently of the page and neutralizes spreadsheet formulas', () => {
    const data = snapshot([caseOf(1, { title: '=HYPERLINK("x")', contractKind: null }), caseOf(2), caseOf(3)]);
    const q = query({ limit: 1, offset: 1, revision: 'a'.repeat(64) });
    const result = buildWorkflowHomeCsv(data, q, ['type', 'amount'], 7);
    expect(result.count).toBe(3);
    expect(result.csv).toContain("'=HYPERLINK");
    expect(result.csv).toContain(';100');
    expect(selectWorkflowHomeRows(data, q, 7)).toHaveLength(3);
  });

  it.each(['=1+1', '+1+1', '-1+1', '@SUM(A1)', '\t=1+1', '\r@SUM(A1)'])('exports untrusted formula-like text literally: %j', value => {
    const data = snapshot([caseOf(1, { title: value, contractKind: null })]);
    expect(buildWorkflowHomeCsv(data, query(), ['type', 'amount'], 7).csv).toContain(`'${value}`);
  });

  it('finds unique case neighbors across invoice pages without returning the complete ID list', () => {
    const data = snapshot([caseOf(1), caseOf(2)], [invoiceOf(1), invoiceOf(2), invoiceOf(3, { caseId: 2 })]);
    const result = workflowHomeNeighbors(data, query({ tab: 'invoices', sort: { key: 'num', dir: 1 }, limit: 1 }), 1, 7);
    expect(result).toEqual({ previousId: null, nextId: 2, total: 2, position: 0 });
    expect(result).not.toHaveProperty('ids');
  });

  it('uses entity-specific KPI labels and tabNouns for contract, deal, and all filter modes (GitLab #23)', () => {
    const data = snapshot([
      ...Array.from({ length: 25 }, (_, i) => caseOf(i + 1, { kind: 'contract' })),
      ...Array.from({ length: 2 }, (_, i) => caseOf(100 + i, { kind: 'deal' })),
    ]);

    const allPage = buildWorkflowHomePage(data, query(), 7);
    expect(allPage.kpis[0]?.value).toBe('25 договоров, 2 сделки');
    expect(allPage.kpis[3]?.value).toBe('25 договоров, 2 сделки');
    expect(allPage.tabNouns[2]).toBe('договоров и сделок');
    for (const kpi of allPage.kpis) {
      expect(kpi.value).not.toMatch(/запис/i);
      expect(kpi.sub).not.toMatch(/запис/i);
    }

    const contractPage = buildWorkflowHomePage(data, query({ filters: { kind: 'contract' } }), 7);
    expect(contractPage.kpis[0]?.value).toBe('25 договоров');
    expect(contractPage.tabNouns).toEqual(['договор', 'договора', 'договоров']);

    const dealPage = buildWorkflowHomePage(data, query({ filters: { kind: 'deal' } }), 7);
    expect(dealPage.kpis[0]?.value).toBe('2 сделки');
    expect(dealPage.tabNouns).toEqual(['сделка', 'сделки', 'сделок']);

    const emptyContractPage = buildWorkflowHomePage(data, query({ filters: { kind: 'contract', city: 'Несуществующий' } }), 7);
    expect(emptyContractPage.kpis[0]?.value).toBe('0 договоров');
    expect(emptyContractPage.tabNouns).toEqual(['договор', 'договора', 'договоров']);
  });
});

describe('CRM-02 · суммы документов по валютам', () => {
  const dollars = caseOf(1, { currency: 'USD', amount: 125, invoiced: 100, debt: 50, invoiceCount: 1 });
  const late = invoiceOf(10, { currency: 'USD', paid: 50, dueAt: '2026-10-01' });

  it.each([true, false])('просроченный рублёвый счёт виден при пустых итогах карточки, оплаченный USD в списке — %s', visible => {
    const paid = invoiceOf(11, { currency: 'USD', paid: 100, issuedAt: '2023-02-01', dueAt: '2023-02-10' });
    const data = snapshot([caseOf(1, { invoiceCount: 2, amount: null, invoiced: null, paid: null, debt: null })],
      [invoiceOf(12, { dueAt: '2026-10-01' }), ...(visible ? [paid] : [])]);
    const q = query({ mode: 'map', filters: { pay: 'overdue' } });
    const page = buildWorkflowHomePage(data, q, 7);
    expect(page.total).toBe(1);
    expect(page.rows[0]).toMatchObject({ pay: 'overdue', c: { amount: null, debt: null },
      currencies: [{ currency: 'RUB', debt: 100, overdue: 100, sum: 0 }] });
    expect(page.footTotals).toEqual({ debt: 100, sum: 0 });
    expect(page.cities[0]?.debt).toBe(100);
    expect(page.kpis[2]?.value).toBe('100 ₽');
    const result = buildWorkflowHomeCsv(data, q, ['amount', 'debt'], 7);
    expect(result.csv).toContain('Ждём, ₽');
    expect(result.csv.split('\r\n')[1]).toBe(';1;100');
    expect(result.csv).not.toContain('USD');
  });

  it('при неизвестном итоге карточки разделяет известный долг, закрытые счета и строки без суммы', () => {
    const data = snapshot([caseOf(1, { currency: 'USD', invoiceCount: 3, amount: null, paid: null, invoiced: null, debt: null })],
      [invoiceOf(11, { currency: 'USD', paid: 10, writtenOffAmount: 20 }),
        invoiceOf(12, { currency: 'USD', ownerClosed: true, dueAt: '2026-10-01' }),
        invoiceOf(13, { currency: 'USD', amount: null, dueAt: '2026-10-01' })]);
    for (const pay of ['wait', 'closed']) {
      const q = query({ filters: { pay } });
      const page = buildWorkflowHomePage(data, q, 7);
      expect(page.rows[0]).toMatchObject({ pay: 'wait', currencies: [
        { currency: 'USD', debt: 70, debtClosed: 100, overdue: 0 },
      ] });
      expect(buildWorkflowHomeCsv(data, q, ['debt'], 7).csv.split('\r\n')[1]).toBe('70;1');
    }
    const missing = snapshot([caseOf(1, { invoiceCount: 1, debt: null })], [invoiceOf(1, { amount: null })]);
    expect(buildWorkflowHomePage(missing, query(), 7).rows[0]).toMatchObject({ pay: 'unknown' });
  });

  it.each(['deal', 'invoices', 'clients'])('только USD во всей выборке %s', tab => {
    const data = snapshot([dollars], [late]);
    const page = buildWorkflowHomePage(data, query({ tab, mode: 'map', group: 'city' }), 7);
    const part = { currency: 'USD', sum: tab === 'invoices' ? 100 : 125, debt: 50 };
    for (const item of [page.footTotals, page.cities[0], page.groups[0]]) {
      expect(item).toMatchObject({ sum: 0, debt: 0, currencies: [part] });
    }
    expect(page.debtBase).toContain('50 USD');
    expect(page.debtBase).not.toContain('₽');
    if (tab === 'clients') {
      expect(page.kpis[1]).toMatchObject({ value: '1', sub: 'ждём 50 USD' });
      expect(page.kpis[2]?.sub).toContain('50 USD');
      expect(page.kpis[3]?.sub).toBe('50 USD');
    }
    const columns = tab === 'deal' ? ['amount', 'debt'] : tab === 'invoices' ? ['rest'] : ['sum', 'debt'];
    const result = buildWorkflowHomeCsv(data, query({ tab }), columns, 7);
    expect(result.csv).toContain('USD');
    expect(result.csv).not.toContain('₽');
    expect(result.csv).toContain('50');
  });

  it('клиент и город с рублями и долларами отделяют задолженность без договора', () => {
    const data = snapshot([dollars, caseOf(2, { partyId: 10, amount: 400, debt: 75, invoiceCount: 1 })], [
      late, invoiceOf(11, { caseId: 2, paid: 25 }), invoiceOf(12, { caseId: null, currency: 'USD', paid: 90 }),
    ]);
    const page = buildWorkflowHomePage(data, query({ tab: 'clients', mode: 'map', group: 'city' }), 7);
    for (const row of [page.footTotals, page.groups[0], page.cities[0], page.rows[0]]) {
      expect(row).toMatchObject({ sum: 400, debt: 75, currencies: expect.arrayContaining([
        expect.objectContaining({ currency: 'USD', sum: 125, debt: 60 }), expect.objectContaining({ currency: 'RUB', sum: 400, debt: 75 }),
      ]) });
    }
    expect(page.kpis[1]?.sub).toContain('60 USD');
    expect(page.kpis[1]?.sub).toContain('75 ₽');
    expect(page.kpis[2]?.sub).toContain('50 USD');
    expect(page.kpis[3]?.act).toBeUndefined();
    const csv = buildWorkflowHomeCsv(data, query({ tab: 'clients' }), ['cl', 'sum', 'debt'], 7);
    expect(csv.count).toBe(1);
    expect(csv.csv).toContain('USD');
    expect(csv.csv).toContain('₽');
    expect(csv.csv).toContain('60');
    expect(csv.csv).toContain('75');
  });

  it('две сделки в разных городах не удваивают долг общего договора на карте', () => {
    const data = snapshot([caseOf(2, { kind: 'deal', moneyOfContracts: [1], debt: null, invoiceCount: 1 }),
      caseOf(3, { kind: 'deal', partyId: 10, moneyOfContracts: [1], debt: null, invoiceCount: 1 }), dollars], [late]);
    const page = buildWorkflowHomePage(data, query({ mode: 'map', group: 'city', filters: { kind: 'deal', pay: 'overdue' } }), 7);
    expect(page.total).toBe(2);
    expect(page.cities.flatMap(city => city.currencies ?? []).filter(c => c.currency === 'USD')).toEqual([{ currency: 'USD', sum: 0, debt: 50 }]);
    expect(page.footTotals.currencies).toContainEqual({ currency: 'USD', sum: 0, debt: 50 });
    expect(page.groups.flatMap(group => group.currencies ?? []).filter(c => c.currency === 'USD')).toEqual([{ currency: 'USD', sum: 0, debt: 50 }]);
    expect(page.cities.find(city => city.currencies)?.city).toBe(page.groups.find(group => group.currencies)?.key);
    for (const kind of ['deal', undefined]) {
      const q = query({ mode: 'map', group: 'city', filters: { kind, pay: 'overdue' }, limit: 1 });
      const { csv, count } = buildWorkflowHomeCsv(data, q, ['debt'], 7);
      const lines = csv.trim().split('\r\n').slice(1);
      expect(count).toBe(kind ? 2 : 3);
      expect(lines).toHaveLength(count);
      expect(lines.filter(line => !line.startsWith(';'))).toEqual([kind ? '50;2' : '50;1']);
      const cityTotal = page.cities.flatMap(city => city.currencies ?? [])
        .reduce((sum, part) => sum + (part.currency === 'USD' ? part.debt : 0), 0);
      expect(lines.reduce((sum, line) => sum + Number(line.split(';')[0]), 0)).toBe(cityTotal);
    }
  });

  it('сверка старого счёта, неизвестная валюта и рублёвый фильтр разделены', () => {
    const data = snapshot([dollars], [late, invoiceOf(12, { currency: null, caseId: null }),
      invoiceOf(14, { currency: 'EUR', caseId: null, issuedAt: '2020-01-02' })]);
    const page = buildWorkflowHomePage(data, query({ tab: 'clients', filters: { pay: 'legacy' } }), 7);
    expect(page.total).toBe(1);
    expect(page.rows[0]).toMatchObject({ currencies: expect.arrayContaining([
      expect.objectContaining({ currency: 'EUR', debtLegacy: 100, debt: 0 }),
      expect.objectContaining({ currency: 'без валюты', debt: 100 }),
    ]) });
    expect(page.debtBase).toContain('100 EUR');
    expect(page.footTotals.debt).toBe(0);
    for (const tab of ['deal', 'invoices', 'clients']) {
      expect(buildWorkflowHomePage(data, query({ tab, filters: { min: '1' } }), 7).total).toBe(0);
    }
  });
});

describe('#730 · дата создания и KPI «Новые за 30 дней» в часовом поясе пользователя', () => {
  const yakutskToday = '2027-01-01';
  const contracts = [
    // A — 01.01.2027 01:00 UTC+9 (= 2026-12-31T16:00:00Z)
    caseOf(1, { title: 'A', amount: 1000, createdAt: '2026-12-31T16:00:00Z' }),
    // B — 01.01.2027 10:00 UTC+9 (= 2027-01-01T01:00:00Z)
    caseOf(2, { title: 'B', amount: 1000, createdAt: '2027-01-01T01:00:00Z' }),
    // C — 02.12.2026 01:00 UTC+9 (= 2026-12-01T16:00:00Z)
    caseOf(3, { title: 'C', amount: 1000, createdAt: '2026-12-01T16:00:00Z' }),
    // D — 01.12.2026 23:00 UTC+9 (= 2026-12-01T14:00:00Z)
    caseOf(4, { title: 'D', amount: 1000, createdAt: '2026-12-01T14:00:00Z' }),
  ];
  const data = snapshot(contracts);
  const q = (patch: Record<string, unknown> = {}) =>
    workflowHomeQuerySchema.parse({ today: yakutskToday, timeZone: 'Asia/Yakutsk', ...patch });
  const ids = (page: ReturnType<typeof buildWorkflowHomePage>) => page.rows.map(row => row.id);
  const sp = (value: string | undefined) => value?.replace(/\u00A0/g, ' ');

  it('в Asia/Yakutsk (UTC+9) фильтры «Создана», плитка «Новые за 30 дней», фасеты и CSV берут локальную дату', () => {
    const all = buildWorkflowHomePage(data, q(), 7);
    const freshKpi = all.kpis.find(kpi => kpi.label === 'Новые за 30 дней')!;
    expect(freshKpi.value).toBe('3 договора');
    expect(sp(freshKpi.sub)).toBe('на 3 000 ₽');

    expect(ids(buildWorkflowHomePage(data, q({ filters: { created: '30' } }), 7))).toEqual([1, 2, 3]);
    expect(ids(buildWorkflowHomePage(data, q({ filters: { created: 'month' } }), 7))).toEqual([1, 2]);
    expect(ids(buildWorkflowHomePage(data, q({ filters: { created: 'year' } }), 7))).toEqual([1, 2]);
    expect(ids(buildWorkflowHomePage(data, q({ filters: { created: 'm:2027-01' } }), 7))).toEqual([1, 2]);
    expect(ids(buildWorkflowHomePage(data, q({ filters: { created: 'prev' } }), 7))).toEqual([3, 4]);

    const createdFacet = all.facets.find(group => group.id === 'created')!;
    expect(createdFacet.options.find(opt => opt.value === '30')?.count).toBe(3);
    expect(createdFacet.options.find(opt => opt.value === 'm:2027-01')?.count).toBe(2);
    expect(createdFacet.options.find(opt => opt.value === 'm:2026-12')?.count).toBe(2);

    const csv = buildWorkflowHomeCsv(data, q({ filters: { created: 'm:2027-01' } }), ['cl', 'created'], 7);
    expect(csv.count).toBe(2);
    expect(csv.csv).toContain(';1;01.01.2027');
    expect(csv.csv).not.toContain('31.12.2026');
  });

  it('в западном часовом поясе (America/New_York, UTC-5) вечерняя карточка не уезжает на следующий день', () => {
    const nyData = snapshot([
      // 31.12.2026 21:00 EST (= 2027-01-01T02:00:00Z)
      caseOf(10, { title: 'NY', amount: 1000, createdAt: '2027-01-01T02:00:00Z' }),
    ]);
    const nyQ = (patch: Record<string, unknown> = {}) =>
      workflowHomeQuerySchema.parse({ today: '2027-01-01', timeZone: 'America/New_York', ...patch });
    expect(ids(buildWorkflowHomePage(nyData, nyQ({ filters: { created: 'month' } }), 7))).toEqual([]);
    expect(ids(buildWorkflowHomePage(nyData, nyQ({ filters: { created: 'prev' } }), 7))).toEqual([10]);
    const csv = buildWorkflowHomeCsv(nyData, nyQ(), ['cl', 'created'], 7);
    expect(csv.csv).toContain(';10;31.12.2026');
  });

  it('отклоняет некорректный часовой пояс в схеме запроса', () => {
    expect(() => workflowHomeQuerySchema.parse({ today: yakutskToday, timeZone: 'Invalid/Zone' })).toThrow();
  });
});
