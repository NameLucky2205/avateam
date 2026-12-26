import { describe, expect, it, vi } from 'vitest';
import { fillBdrPlanFromPrevious, fillMoneyPlanFromPrevious } from './money-plan-report.js';
import { buildMoneyReport } from './money-model.js';

const mocks = vi.hoisted(() => ({ bdr: vi.fn(), money: vi.fn(), fill: vi.fn() }));
vi.mock('./bdr-report.js', () => ({ bdrReport: mocks.bdr }));
vi.mock('./money-report.js', () => ({ moneyReportFor: mocks.money }));
vi.mock('./plan-fill.js', () => ({ fillCells: vi.fn(), fillEmptyPlanCells: mocks.fill }));

describe('план по прошлому году', () => {
  it('не записывает прошлогодние обороты при неизвестной статье ДДС', async () => {
    const report = buildMoneyReport({
      columns: ['2026-01'], by: 'item', items: new Map([['known', { ref: 'known', title: 'Поступления', parentRef: null, isFolder: false, predefined: null }]]),
      months: [{ key: '2026-01', fetchedAt: 'x', movements: [{
        itemRef: 'missing', scenarioRef: null, income: 100, outcome: 100,
        place: { ref: null, kind: 'bank' }, party: { ref: null, catalog: null },
      }] }],
      balances: null, scenarios: [], placeTitles: new Map(), partyTitles: new Map(), error: null,
    });
    mocks.money.mockResolvedValueOnce(report);
    await expect(fillMoneyPlanFromPrevious(1, 2027, 1)).resolves.toEqual({ filled: 0, error: expect.stringContaining('2026-01') });
    expect(mocks.fill).not.toHaveBeenCalled();
  });

  it('при непроверенном источнике оба плана остаются неизменными', async () => {
    const error = 'Нет справочника сценариев 1С';
    mocks.bdr.mockResolvedValue({ factError: error, rows: [{ fact: [620] }] });
    mocks.money.mockResolvedValue({ error, rows: [{ byMonth: [620] }] });
    await expect(fillBdrPlanFromPrevious(1, 2027, 1)).resolves.toEqual({ filled: 0, error });
    await expect(fillMoneyPlanFromPrevious(1, 2027, 1)).resolves.toEqual({ filled: 0, error });
    expect(mocks.fill).not.toHaveBeenCalled();
  });
});
