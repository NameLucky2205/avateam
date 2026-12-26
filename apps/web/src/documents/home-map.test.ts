import { describe, expect, it } from 'vitest';
import type { WorkflowHome, WorkflowHomeParty } from '@avateam/shared';
import { buildRows, type ClientRow } from './home-model';
import { NO_CITY, citiesOf, layoutMap } from './home-map';

const party = (id: number, city: string | null, lat: number | null, lon: number | null): WorkflowHomeParty =>
  ({ id, title: `Клиент ${id}`, inn: null, city, region: null, lat, lon });
const client = (p: WorkflowHomeParty, sum: number, debt: number, worst: ClientRow['worst']): ClientRow => ({
  type: 'client', id: p.id, party: p, deals: 1, contracts: 0, active: 1, sum, debt, debtOutside: 0, debtClosed: 0, debtLegacy: 0, overdue: worst === 'overdue' ? debt : 0, nextDue: null,
  worst, managers: [], managerIds: [],
});

describe('карта клиентов', () => {
  const rows = [
    client(party(1, 'Якутск', 62.03, 129.73), 3_000_000, 500_000, 'wait'),
    client(party(2, 'Якутск', 62.01, 129.71), 1_000_000, 200_000, 'overdue'),
    client(party(3, 'Мирный', 62.54, 113.96), 800_000, 0, 'paid'),
    client(party(4, 'Москва', 55.75, 37.62), 100_000, 0, 'none'),
    client(party(5, null, null, null), 50_000, 0, 'none'),
  ];

  it('город собирает клиентов, худшее состояние и долг', () => {
    const cities = citiesOf(rows);
    const yakutsk = cities.find(item => item.city === 'Якутск')!;
    expect(yakutsk).toMatchObject({ n: 2, sum: 4_000_000, debt: 700_000, worst: 'overdue', offMap: false });
    expect(yakutsk.lat).toBeCloseTo(62.02);
    expect(cities[0]!.city).toBe('Якутск');
    expect(cities.find(item => item.city === NO_CITY)).toMatchObject({ lat: null, n: 1 });
  });

  it('далёкий город не растягивает карту, а уходит в список', () => {
    const cities = citiesOf(rows);
    expect(cities.find(item => item.city === 'Москва')!.offMap).toBe(true);
    const layout = layoutMap(cities);
    expect(layout.bubbles.map(item => item.city).sort()).toEqual(['Мирный', 'Якутск']);
    for (const bubble of layout.bubbles) {
      expect(bubble.x).toBeGreaterThan(0); expect(bubble.x).toBeLessThan(layout.width);
      expect(bubble.y).toBeGreaterThan(0); expect(bubble.y).toBeLessThan(layout.height);
    }
    expect(layout.bubbles[0]!.r).toBeGreaterThan(layout.bubbles[1]!.r);
    expect(layout.river).not.toBe('');
    expect(layout.regionLabel).not.toBeNull();
  });

  it('без координат карта пустая', () => {
    expect(layoutMap(citiesOf([rows[4]!])).bubbles).toEqual([]);
  });

  // Жучок №110: «Где ждём денег» не должен звать к закрытому договору 2019 г.
  it('закрытая карточка с неоплаченным счётом в «ждём» города не идёт', () => {
    const p = party(6, 'Сунтар', 62.15, 117.63);
    const data: WorkflowHome = {
      cases: [{ id: 6, kind: 'contract', title: 'Договор КЭП', stage: 'finished', stageName: 'Завершён', stageColor: null, stageActive: false,
        partyId: 6, assignees: [], amount: 4100, amountFromField: true, currency: 'RUB', contractKind: null, invoiced: 4100, paid: 0,
        unallocated: null, debt: 4100, invoiceCount: 1, plannedDueAt: null, createdAt: '2019-01-24T00:00:00Z', updatedAt: '2019-01-24T00:00:00Z' }],
      invoices: [{ id: 60, number: '17', issuedAt: '2019-01-24', dueAt: '2019-01-31', amount: 4100, paid: 0, currency: 'RUB', partyId: 6, caseId: 6,
        onecContract: null, ownerClosed: true }],
      parties: [p], stages: { deal: [], contract: [] }, truncated: { deal: 0, contract: 0 }, limit: 2500,
    };
    expect(citiesOf(buildRows(data, '2026-10-17').deal)[0]).toMatchObject({ city: 'Сунтар', sum: 4100, debt: 0, worst: 'closed' });
  });
});
