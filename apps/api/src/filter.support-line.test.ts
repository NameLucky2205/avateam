import { describe, expect, it } from 'vitest';
import { compileFilter, compileSort, filterDataKeys, sortDataKeys } from './filter.js';

describe('Filter DSL: supportLine and channel fields', () => {
  it('compiles supportLine using COALESCE(r.data->>\'support_line\', \'l1\')', () => {
    const params: unknown[] = [];
    const { sql } = compileFilter({
      logic: 'AND',
      items: [{ field: 'supportLine', op: 'eq', value: 'l1' }],
    }, params);
    expect(sql).toBe("COALESCE(r.data->>'support_line', 'l1') = $1");
    expect(params).toEqual(['l1']);
  });

  it('supports in operator for supportLine and eq/in for channel', () => {
    const params: unknown[] = [];
    const { sql } = compileFilter({
      logic: 'AND',
      items: [
        { field: 'supportLine', op: 'in', value: ['l1', 'l2'] },
        { field: 'channel', op: 'eq', value: 'Telegram' },
      ],
    }, params);
    expect(sql).toBe("COALESCE(r.data->>'support_line', 'l1') = ANY($1) AND r.data->>'channel' = $2");
    expect(params).toEqual([['l1', 'l2'], 'Telegram']);
  });

  it('supports sorting by supportLine and channel', () => {
    expect(compileSort([{ field: 'supportLine', dir: 'asc' }]))
      .toBe("NULLIF(COALESCE(r.data->>'support_line', 'l1')::text, '') ASC NULLS LAST, r.id DESC");
    expect(compileSort([{ field: 'channel', dir: 'desc' }]))
      .toBe("NULLIF(r.data->>'channel'::text, '') DESC NULLS LAST, r.id DESC");
  });

  it('tracks supportLine and channel in filterDataKeys/sortDataKeys for field-level RBAC', () => {
    expect(filterDataKeys({
      logic: 'AND',
      items: [
        { field: 'supportLine', op: 'eq', value: 'l2' },
        { field: 'channel', op: 'eq', value: 'E-mail' },
      ],
    })).toEqual(['support_line', 'channel']);
    expect(sortDataKeys([{ field: 'supportLine' }, { field: 'channel' }]))
      .toEqual(['support_line', 'channel']);
  });
});
