import { describe, expect, it, vi } from 'vitest';

vi.mock('./db.js', () => ({ pool: {}, tx: vi.fn() }));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
import { decodeVisitCursor, encodeVisitCursor } from './record-presence.js';
import { recordVisitSchema, recordVisitsQuerySchema } from './record-presence-routes.js';

describe('история посещений принимает только ограниченную страницу', () => {
  it('сохраняет точный bigint в курсоре и отклоняет повреждённые или переполненные значения', () => {
    const id = '9223372036854775807';
    expect(decodeVisitCursor(encodeVisitCursor(id))).toBe(id);
    for (const value of ['', 'abc', encodeVisitCursor('0'), encodeVisitCursor('-1'), encodeVisitCursor('1 OR true'), encodeVisitCursor('9223372036854775808')]) {
      expect(() => decodeVisitCursor(value)).toThrow('Неверная страница');
    }
  });
  it('не принимает произвольного сотрудника и не разрешает неограниченную выгрузку', () => {
    const visitId = '44bf05dd-bfa1-43ca-b643-97e810bd0ccd';
    expect(recordVisitSchema.parse({ visitId })).toEqual({ visitId });
    expect(recordVisitSchema.safeParse({ visitId, userId: 2 }).success).toBe(false);
    expect(recordVisitSchema.safeParse({ visitId: 'not-a-uuid' }).success).toBe(false);
    expect(recordVisitsQuerySchema.parse({})).toEqual({ limit: 30 });
    expect(recordVisitsQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(recordVisitsQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(recordVisitsQuerySchema.safeParse({ before: 'x'.repeat(65) }).success).toBe(false);
  });
});
