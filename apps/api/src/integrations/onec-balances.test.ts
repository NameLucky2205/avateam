import { describe, expect, it } from 'vitest';
import { balancesByInn } from './onec-balances.js';

describe('сальдо 1С по ИНН', () => {
  const inn = new Map([['a', '7700000016'], ['b', '7700000016'], ['c', '7700000023']]);
  it('ссылки одного ИНН (филиалы, дубли в 1С) складываются, долг и аванс раздельно', () => {
    expect(balancesByInn([
      { partyRef: 'a', kind: 'debt', amount: 1000 }, { partyRef: 'b', kind: 'debt', amount: 500 },
      { partyRef: 'a', kind: 'advance', amount: -300 }, { partyRef: 'c', kind: 'advance', amount: -10 },
    ], inn)).toEqual([
      { inn: '7700000016', debt: 1500, advance: -300 },
      { inn: '7700000023', debt: 0, advance: -10 },
    ]);
  });
  it('контрагент 1С без ИНН не сверяется', () => {
    expect(balancesByInn([{ partyRef: 'x', kind: 'debt', amount: 5 }], inn)).toEqual([]);
  });
});
