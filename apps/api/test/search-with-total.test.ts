import { describe, expect, it } from 'vitest';
import { recordSearchSchema } from '@avateam/shared';

// Контракт POST /api/records/search: догрузка страниц может не считать total
// (перенос 6c99d774 из origin/main, без keyset — см. records/server-query.ts).
// Сама выборка без count(*) проверяется на базе в record-read-access.test.ts.
describe('recordSearchSchema.withTotal', () => {
  it('принимает флаг и по-прежнему строгий', () => {
    expect(recordSearchSchema.parse({ page: 2, limit: 200, withTotal: false })).toEqual({ page: 2, limit: 200, withTotal: false });
    expect(recordSearchSchema.parse({})).toEqual({});
    expect(recordSearchSchema.safeParse({ withTotal: 'no' }).success).toBe(false);
    expect(recordSearchSchema.safeParse({ afterId: 5 }).success).toBe(false);
  });
});
