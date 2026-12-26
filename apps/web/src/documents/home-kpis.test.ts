import { describe, expect, it } from 'vitest';
import type { WorkflowHome, WorkflowHomeCase, WorkflowHomeInvoice } from '@avateam/shared';
import { buildRows } from './home-model';
import { buildKpis, debtBaseNote, debtSplit } from './home-kpis';

const TODAY = '2026-10-17';
const caseOf = (patch: Partial<WorkflowHomeCase>): WorkflowHomeCase => ({
  id: 1, kind: 'contract', title: 'Сопровождение', stage: 'active', stageName: 'Действующий', stageColor: null, stageActive: true,
  partyId: 10, assignees: [], amount: 5000, amountFromField: true, currency: 'RUB', contractKind: null,
  invoiced: 4100, paid: 0, unallocated: null, debt: 4100, invoiceCount: 1, plannedDueAt: null,
  createdAt: '2025-10-22T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', ...patch,
});
const invoiceOf = (patch: Partial<WorkflowHomeInvoice>): WorkflowHomeInvoice => ({
  id: 100, number: '1', issuedAt: '2019-03-01', dueAt: '2019-03-08', amount: 4100, paid: 0, currency: 'RUB',
  partyId: 10, caseId: 1, onecContract: null, ...patch,
});

/**
 * Жучки №110, №144, №145: «ждём» на трёх вкладках считался по разным
 * множествам счетов без подписи. База одна — остаток выставленных счетов 1С —
 * и подпись говорит, какая часть её на этой вкладке и где остальное.
 */
describe('база «ждём» на вкладках Документооборота', () => {
  const data: WorkflowHome = {
    cases: [caseOf({}), caseOf({ id: 2, stageActive: false, stageName: 'Завершён', debt: 4100 })],
    invoices: [
      invoiceOf({}),
      invoiceOf({ id: 101, caseId: 2 }),
      // Без договора ERP — свежие: счёт до 2023 года без договора — «сверить с 1С» (104).
      invoiceOf({ id: 102, caseId: null, amount: 1000, issuedAt: '2026-09-01', dueAt: '2026-09-08' }),
      invoiceOf({ id: 103, caseId: null, partyId: null, amount: 7000, issuedAt: '2026-09-01', dueAt: '2026-09-08', onecParty: { inn: '7700000001', name: 'ООО «Новый»' } }),
      invoiceOf({ id: 104, caseId: null, amount: 900_000, issuedAt: '2021-06-01', dueAt: '2021-06-08' }),
    ],
    parties: [{ id: 10, title: 'ООО «Гарант»', inn: '1435000000', city: null, region: null, lat: null, lon: null }],
    stages: { deal: [], contract: [] }, truncated: { deal: 0, contract: 0 }, limit: 2500,
  };
  const rows = buildRows(data, TODAY);

  it('делит долг на счета карточек ERP в работе, закрытых, без договора ERP и без клиента в ERP', () => {
    expect(debtSplit(rows)).toEqual({ cases: 4100, closed: 4100, legacy: 900_000, noCase: 1000, noClient: 7000 });
  });

  it('подпись каждой вкладки называет свою часть и где остальное', () => {
    const split = debtSplit(rows);
    expect(debtBaseNote('deal', split)).toContain('по закрытым');
    expect(debtBaseNote('deal', split)).toContain('в «Ждём» не входят');
    expect(debtBaseNote('deal', split)).toContain('во вкладке «Счета»');
    expect(debtBaseNote('clients', split)).toContain('по закрытым');
    expect(debtBaseNote('invoices', split)).toContain('по закрытым');
    expect(debtBaseNote('clients', split)).toContain('без договора ERP');
    expect(debtBaseNote('invoices', split)).toContain('клиентов, которых нет в ERP');
    expect(debtBaseNote('today', split)).toBeNull();
  });

  // Решение владельца 21.10.2026: счета до 2023 года без договора ERP — не «ждём», а сверка с 1С.
  it('счета до 2023 года без договора ERP — отдельной фразой на всех вкладках', () => {
    const split = debtSplit(rows);
    for (const tab of ['deal', 'clients', 'invoices'] as const) {
      expect(sp(debtBaseNote(tab, split)!)).toContain('900 тыс ₽ — по счетам до 2023 г., без договора ERP: в «Ждём» не входят');
    }
    expect(debtBaseNote('invoices', { cases: 0, closed: 0, legacy: 900_000, noCase: 0, noClient: 0 })).not.toBeNull();
  });

  it('без счетов подписи нет', () => {
    expect(debtBaseNote('deal', { cases: 0, closed: 0, legacy: 0, noCase: 0, noClient: 0 })).toBeNull();
  });

  it('просроченное подписано как часть ожидаемого', () => {
    const labels = buildKpis('deal', rows.deal, rows, {}, TODAY).map(kpi => kpi.label);
    expect(labels).toContain('Из них просрочено');
    expect(buildKpis('invoices', rows.invoices, rows, {}, TODAY).map(kpi => kpi.label)).toContain('Из них просрочено');
  });

  // Жучки №110, №144: «Ждём денег 675 тыс» = «Просрочено 675 тыс» — почти всё
  // из закрытых договоров 2019–2020 гг. Закрытые в «Ждём» не входят.
  it('«Ждём» и «Из них просрочено» — по карточкам в работе; закрытые — отдельной строкой', () => {
    const tiles = buildKpis('deal', rows.deal, rows, {}, TODAY);
    const wait = tiles.find(kpi => kpi.label === 'Ждём денег')!;
    expect(sp(wait.value)).toBe('4 100 ₽');
    expect(sp(wait.sub)).toContain('ещё 4 100 ₽ по закрытым');
    expect(sp(tiles.find(kpi => kpi.label === 'Из них просрочено')!.value)).toBe('4 100 ₽');
    expect(sp(buildKpis('invoices', rows.invoices, rows, {}, TODAY).find(kpi => kpi.label === 'Ждём по счетам')!.value)).toBe('12 тыс ₽');
  });

  // Жучок №144 / GitLab #23: вкладка — сделки и договоры; плитки называют
  // конкретные сущности (договоры/сделки или их разбивку), а не «записи».
  it('плитки называют то, что считают: договоры, сделки или разбивку без слова «записи»', () => {
    expect(buildKpis('deal', rows.deal, rows, {}, TODAY)[0]!.value).toBe('1 договор');
    const mixed = buildRows({ ...data, cases: [...data.cases, caseOf({ id: 3, kind: 'deal', createdAt: '2026-10-10T00:00:00Z', amount: null, invoiceCount: 0, debt: null, invoiced: null })] }, TODAY);
    const tiles = buildKpis('deal', mixed.deal, mixed, {}, TODAY);
    expect(tiles[0]!.value).toBe('1 договор, 1 сделка');
    const fresh = tiles.find(kpi => kpi.label === 'Новые за 30 дней')!;
    expect(fresh.value).toBe('1 сделка');
    expect(fresh.sub).toBe('сумма не указана');
  });
});

describe('склонение KPI-плиток Документооборота по виду (GitLab #23)', () => {
  function kpisFor(
    contracts: number,
    deals: number,
    activeKind?: 'contract' | 'deal',
  ) {
    const cases: WorkflowHomeCase[] = [
      ...Array.from({ length: contracts }, (_, i) => caseOf({ id: i + 1, kind: 'contract', createdAt: '2026-10-10T00:00:00Z' })),
      ...Array.from({ length: deals }, (_, i) => caseOf({ id: contracts + i + 1, kind: 'deal', createdAt: '2026-10-10T00:00:00Z' })),
    ];
    const built = buildRows({
      cases, invoices: [], parties: [], stages: { deal: [], contract: [] }, truncated: { deal: 0, contract: 0 }, limit: 2500,
    }, TODAY);
    const filtered = activeKind ? built.deal.filter(r => r.c.kind === activeKind) : built.deal;
    return buildKpis('deal', filtered, built, activeKind ? { kind: activeKind } : {}, TODAY);
  }

  it.each([
    [1, '1 договор'],
    [2, '2 договора'],
    [5, '5 договоров'],
    [21, '21 договор'],
    [27, '27 договоров'],
    [311, '311 договоров'],
    [0, '0 договоров'],
  ] as const)('фильтр «Договоры»: %i → %s', (count, expected) => {
    const tiles = kpisFor(count, 3, 'contract');
    expect(tiles[0]!.value).toBe(expected);
    expect(tiles[3]!.value).toBe(expected);
    for (const tile of tiles) {
      expect(tile.value).not.toMatch(/запис/i);
      expect(tile.sub).not.toMatch(/запис/i);
    }
  });

  it.each([
    [1, '1 сделка'],
    [2, '2 сделки'],
    [5, '5 сделок'],
    [21, '21 сделка'],
    [27, '27 сделок'],
    [311, '311 сделок'],
    [0, '0 сделок'],
  ] as const)('фильтр «Сделки»: %i → %s', (count, expected) => {
    const tiles = kpisFor(4, count, 'deal');
    expect(tiles[0]!.value).toBe(expected);
    expect(tiles[3]!.value).toBe(expected);
    for (const tile of tiles) {
      expect(tile.value).not.toMatch(/запис/i);
      expect(tile.sub).not.toMatch(/запис/i);
    }
  });

  it('режим «Все»: точная разбивка договоров и сделок, без «записей»', () => {
    const mixed311 = kpisFor(290, 21);
    expect(mixed311[0]!.value).toBe('290 договоров, 21 сделка');
    expect(mixed311[3]!.value).toBe('290 договоров, 21 сделка');

    const mixed27 = kpisFor(25, 2);
    expect(mixed27[0]!.value).toBe('25 договоров, 2 сделки');

    const mixed5 = kpisFor(1, 4);
    expect(mixed5[0]!.value).toBe('1 договор, 4 сделки');

    const onlyContracts = kpisFor(311, 0);
    expect(onlyContracts[0]!.value).toBe('311 договоров');

    const onlyDeals = kpisFor(0, 27);
    expect(onlyDeals[0]!.value).toBe('27 сделок');

    const empty = kpisFor(0, 0);
    expect(empty[0]!.value).toBe('0 договоров и сделок');
    expect(empty[3]!.value).toBe('0 договоров и сделок');
  });
});

/** Intl ставит неразрывные пробелы между разрядами; в ожиданиях пишем обычные. */
function sp(text: string | undefined): string | undefined {
  return text?.replace(/ /g, ' ');
}
