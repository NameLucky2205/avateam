import { describe, it, expect } from 'vitest';
import { evaluateConditions, type Conditions, type RecordContext } from './conditions.js';

function ctx(overrides: Partial<RecordContext> = {}): RecordContext {
  return {
    status: 'new',
    title: 'Заявка №42',
    data: { amount: 100, tags: ['vip', 'urgent'], note: '', owner: 'alice' },
    ...overrides,
  };
}

function cond(logic: 'AND' | 'OR', items: Conditions['items']): Conditions {
  return { logic, items };
}

describe('evaluateConditions', () => {
  it('returns true when there are no condition items', () => {
    expect(evaluateConditions(cond('AND', []), ctx())).toBe(true);
  });

  it('eq matches resolved status field', () => {
    const c = cond('AND', [{ field: 'status', op: 'eq', value: 'new' }]);
    expect(evaluateConditions(c, ctx())).toBe(true);
    expect(evaluateConditions(c, ctx({ status: 'done' }))).toBe(false);
  });

  it('neq compares title field', () => {
    const c = cond('AND', [{ field: 'title', op: 'neq', value: 'other' }]);
    expect(evaluateConditions(c, ctx())).toBe(true);
  });

  it('contains works for arrays and strings in data.*', () => {
    const arrayCond = cond('AND', [{ field: 'data.tags', op: 'contains', value: 'vip' }]);
    expect(evaluateConditions(arrayCond, ctx())).toBe(true);

    const stringCond = cond('AND', [{ field: 'title', op: 'contains', value: '42' }]);
    expect(evaluateConditions(stringCond, ctx())).toBe(true);

    const missCond = cond('AND', [{ field: 'data.tags', op: 'contains', value: 'absent' }]);
    expect(evaluateConditions(missCond, ctx())).toBe(false);
  });

  it('empty and notEmpty handle blank, missing and present values', () => {
    expect(
      evaluateConditions(cond('AND', [{ field: 'data.note', op: 'empty' }]), ctx())
    ).toBe(true);
    expect(
      evaluateConditions(cond('AND', [{ field: 'data.missing', op: 'empty' }]), ctx())
    ).toBe(true);
    expect(
      evaluateConditions(cond('AND', [{ field: 'data.owner', op: 'notEmpty' }]), ctx())
    ).toBe(true);
  });

  it('gt and lt compare numeric values, false on non-numeric', () => {
    expect(
      evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'gt', value: 50 }]), ctx())
    ).toBe(true);
    expect(
      evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'lt', value: 50 }]), ctx())
    ).toBe(false);
    expect(
      evaluateConditions(cond('AND', [{ field: 'title', op: 'gt', value: 1 }]), ctx())
    ).toBe(false);
  });

  it('AND requires every item, OR requires at least one', () => {
    const items: Conditions['items'] = [
      { field: 'status', op: 'eq', value: 'new' },
      { field: 'data.amount', op: 'gt', value: 1000 }, // false
    ];
    expect(evaluateConditions(cond('AND', items), ctx())).toBe(false);
    expect(evaluateConditions(cond('OR', items), ctx())).toBe(true);
  });

  it('OR is false when no items match', () => {
    const items: Conditions['items'] = [
      { field: 'status', op: 'eq', value: 'done' },
      { field: 'data.amount', op: 'lt', value: 10 },
    ];
    expect(evaluateConditions(cond('OR', items), ctx())).toBe(false);
  });
});
