import { describe, it, expect } from 'vitest';
import { setLocaleProvider } from '@avateam/shared';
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

  describe('#489 primitive coercion for eq / neq / contains', () => {
    it('matches numeric fields against stringified UI values in eq and neq', () => {
      const c = ctx({ data: { amount: 1000, zero: 0, delta: -12.5, code: '007' } });

      expect(evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'eq', value: '1000' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'eq', value: ' 1000 ' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'neq', value: '1000' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'neq', value: '500' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.zero', op: 'eq', value: '0' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.delta', op: 'eq', value: '-12.5' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.delta', op: 'eq', value: '-12,5' }]), c)).toBe(true);
      // Reverse direction: string stored in data, numeric literal in condition
      expect(evaluateConditions(cond('AND', [{ field: 'data.code', op: 'eq', value: 7 }]), c)).toBe(true);
      // String vs string stays exact (does not collapse leading zeros)
      expect(evaluateConditions(cond('AND', [{ field: 'data.code', op: 'eq', value: '7' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.code', op: 'eq', value: '007' }]), c)).toBe(true);
    });

    it('matches boolean fields against "true"/"false" strings in eq and neq', () => {
      const c = ctx({ data: { vip: true, archived: false } });

      expect(evaluateConditions(cond('AND', [{ field: 'data.vip', op: 'eq', value: 'true' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.vip', op: 'eq', value: ' TRUE ' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.vip', op: 'neq', value: 'true' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.vip', op: 'eq', value: 'false' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.archived', op: 'eq', value: 'false' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.archived', op: 'neq', value: 'false' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.archived', op: 'neq', value: 'true' }]), c)).toBe(true);
    });

    it('preserves type safety on empty, null, undefined, boolean-vs-number, and invalid numeric strings', () => {
      const c = ctx({
        data: { zero: 0, one: 1, flagFalse: false, flagTrue: true, empty: '', missing: null, sixteen: 16 },
      });

      // Empty / whitespace strings never match 0 or false
      expect(evaluateConditions(cond('AND', [{ field: 'data.zero', op: 'eq', value: '' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.zero', op: 'eq', value: '   ' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.flagFalse', op: 'eq', value: '' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.flagFalse', op: 'eq', value: '   ' }]), c)).toBe(false);

      // null / undefined never coerce to "", "0", "false", or "null"
      expect(evaluateConditions(cond('AND', [{ field: 'data.missing', op: 'eq', value: '' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.missing', op: 'eq', value: 'null' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.missing', op: 'eq', value: '0' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.absent', op: 'eq', value: '' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.absent', op: 'eq', value: 'false' }]), c)).toBe(false);

      // Booleans do not coerce to numbers or "0"/"1"
      expect(evaluateConditions(cond('AND', [{ field: 'data.flagFalse', op: 'eq', value: 0 }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.flagFalse', op: 'eq', value: '0' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.flagTrue', op: 'eq', value: 1 }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.flagTrue', op: 'eq', value: '1' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.zero', op: 'eq', value: false }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.one', op: 'eq', value: true }]), c)).toBe(false);

      // Hex / Infinity / NaN strings do not match numbers
      expect(evaluateConditions(cond('AND', [{ field: 'data.sixteen', op: 'eq', value: '0x10' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.zero', op: 'eq', value: 'Infinity' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.zero', op: 'eq', value: 'NaN' }]), c)).toBe(false);
    });

    it('coerces numbers and booleans inside arrays for contains without false positives on empty/null', () => {
      const c = ctx({
        data: { ids: [10, 20, 30], zeros: [0], flags: [true], text: 'undefined marker' },
      });

      expect(evaluateConditions(cond('AND', [{ field: 'data.ids', op: 'contains', value: '20' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.ids', op: 'contains', value: 20 }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.ids', op: 'contains', value: '' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.zeros', op: 'contains', value: '' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.zeros', op: 'contains', value: '0' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.flags', op: 'contains', value: 'true' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.flags', op: 'contains', value: 'false' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.text', op: 'contains', value: undefined }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.text', op: 'contains', value: null }]), c)).toBe(false);
    });

    it('handles Russian decimal strings in gt and lt while rejecting blank strings', () => {
      const c = ctx({ data: { amount: 1000.5 } });
      expect(evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'gt', value: '1 000,25' }]), c)).toBe(true);
      expect(evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'lt', value: '1 000,25' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'gt', value: '' }]), c)).toBe(false);
    });

    it('evaluates numeric strings identically regardless of active locale (ru vs en) and rejects ambiguous comma-thousands', () => {
      const c = ctx({ data: { amount: 100.5, big: 1000.5, small: 0.234, thousand: 5234, fivePoint: 5.234 } });

      for (const locale of ['ru', 'en'] as const) {
        setLocaleProvider(() => locale);
        try {
          // Canonical dot and unambiguous single-comma / space-grouped strings behave identically
          expect(evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'eq', value: '100.5' }]), c)).toBe(true);
          expect(evaluateConditions(cond('AND', [{ field: 'data.amount', op: 'eq', value: '100,5' }]), c)).toBe(true);
          expect(evaluateConditions(cond('AND', [{ field: 'data.small', op: 'eq', value: '0,234' }]), c)).toBe(true);
          expect(evaluateConditions(cond('AND', [{ field: 'data.big', op: 'gt', value: '1 000,25' }]), c)).toBe(true);

          // Ambiguous comma-thousands ("5,234", "1,234,567", "1,234.56") are rejected in both locales
          expect(evaluateConditions(cond('AND', [{ field: 'data.thousand', op: 'eq', value: '5,234' }]), c)).toBe(false);
          expect(evaluateConditions(cond('AND', [{ field: 'data.fivePoint', op: 'eq', value: '5,234' }]), c)).toBe(false);
          expect(evaluateConditions(cond('AND', [{ field: 'data.thousand', op: 'gt', value: '1,234' }]), c)).toBe(false);
          expect(evaluateConditions(cond('AND', [{ field: 'data.thousand', op: 'lt', value: '1,234,567' }]), c)).toBe(false);
          expect(evaluateConditions(cond('AND', [{ field: 'data.big', op: 'lt', value: '1,234.56' }]), c)).toBe(false);
          expect(evaluateConditions(cond('AND', [{ field: 'data.big', op: 'lt', value: '1.234,56' }]), c)).toBe(false);
        } finally {
          setLocaleProvider(null);
        }
      }
    });

    it('never resolves Object.prototype properties on ctx.data (toString, constructor, valueOf)', () => {
      const c = ctx({ data: {} });

      for (const protoKey of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
        expect(evaluateConditions(cond('AND', [{ field: `data.${protoKey}`, op: 'empty' }]), c)).toBe(true);
        expect(evaluateConditions(cond('AND', [{ field: `data.${protoKey}`, op: 'notEmpty' }]), c)).toBe(false);
        expect(evaluateConditions(cond('AND', [{ field: `data.${protoKey}`, op: 'contains', value: 'function' }]), c)).toBe(false);
      }

      // Own properties with the same name still resolve normally
      const own = ctx({ data: { toString: 'custom-label' } });
      expect(evaluateConditions(cond('AND', [{ field: 'data.toString', op: 'eq', value: 'custom-label' }]), own)).toBe(true);
    });

    it('returns false in contains when non-array actual or expected is an object, function, or symbol', () => {
      const sym = Symbol('tag');
      const fn = () => 'hello';
      const c = ctx({
        data: {
          obj: { nested: 1 },
          fn,
          sym,
          strObj: 'prefix [object Object] suffix',
          strFn: 'function () {}',
          strSym: 'Symbol(tag)',
        },
      });

      expect(evaluateConditions(cond('AND', [{ field: 'data.obj', op: 'contains', value: 'Object' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.obj', op: 'contains', value: '[object' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.fn', op: 'contains', value: 'hello' }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.sym', op: 'contains', value: 'tag' }]), c)).toBe(false);

      expect(evaluateConditions(cond('AND', [{ field: 'data.strObj', op: 'contains', value: { a: 1 } }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.strFn', op: 'contains', value: fn }]), c)).toBe(false);
      expect(evaluateConditions(cond('AND', [{ field: 'data.strSym', op: 'contains', value: sym }]), c)).toBe(false);
    });
  });
});
