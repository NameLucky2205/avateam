import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  bdrArticles: vi.fn(),
  bdrFact: vi.fn(),
  bdrPlan: vi.fn(),
  accountTimezone: vi.fn(async () => 'Europe/Moscow'),
}));

vi.mock('./bdr-fact.js', () => ({ bdrArticles: mocks.bdrArticles, bdrFact: mocks.bdrFact }));
vi.mock('./bdr-plan.js', () => ({ bdrPlan: mocks.bdrPlan }));
vi.mock('../metamodel.js', () => ({ accountTimezone: mocks.accountTimezone }));

import { bdrReport } from './bdr-report.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bdrArticles.mockResolvedValue(new Map());
  mocks.bdrFact.mockResolvedValue({ months: [], error: null });
  mocks.bdrPlan.mockResolvedValue([]);
});

describe('bdrReport (#577)', () => {
  it('передаёт fresh=true в bdrArticles раньше bdrFact при принудительном обновлении из 1С', async () => {
    const order: string[] = [];
    const refreshedChart = new Map([['ref-new', { ref: 'ref-new', code: '26.09', title: 'Новый субсчёт', parentRef: null }]]);
    mocks.bdrArticles.mockImplementationOnce(async () => {
      order.push('articles');
      return refreshedChart;
    });
    mocks.bdrFact.mockImplementationOnce(async () => {
      order.push('fact');
      return { months: [], error: null };
    });

    await bdrReport(3, 2026, true);

    expect(order).toEqual(['articles', 'fact']);
    expect(mocks.bdrArticles).toHaveBeenCalledWith(3, { fresh: true });
    expect(mocks.bdrFact).toHaveBeenCalledWith(3, 2026, expect.any(Object), refreshedChart, { fresh: true });
  });
});
