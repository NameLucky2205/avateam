import { describe, expect, it } from 'vitest';
import { assertActivityAdmin } from './user-activity.js';
import { presenceSchema, activityQuerySchema } from './user-activity-routes.js';

describe('activity access and input', () => {
  it('denies ordinary members and permits administrators', () => {
    expect(() => assertActivityAdmin({ role: 'member' })).toThrow('администратору');
    expect(() => assertActivityAdmin({ role: 'admin' })).not.toThrow();
    expect(() => assertActivityAdmin({ role: 'owner' })).not.toThrow();
  });
  it('does not allow selecting another actor or sending arbitrary URLs/input', () => {
    expect(presenceSchema.safeParse({ idleSeconds: 0, view: 'admin', userId: 1 }).success).toBe(false);
    expect(presenceSchema.safeParse({ idleSeconds: -1, view: 'admin' }).success).toBe(false);
    expect(presenceSchema.safeParse({ idleSeconds: 121, view: 'admin' }).success).toBe(false);
    expect(presenceSchema.safeParse({ idleSeconds: 0, view: 'mail?body=secret' }).success).toBe(false);
    expect(presenceSchema.safeParse({ idleSeconds: 20, view: 'counterparty', recordId: 12 }).success).toBe(true);
  });
  it('bounds history queries', () => {
    expect(activityQuerySchema.parse({})).toEqual({ days: 30, kind: 'all', page: 1 });
    for (const input of [{ days: 0 }, { days: 366 }, { page: -1 }, { page: 10001 }, { kind: 'sql' }]) {
      expect(activityQuerySchema.safeParse(input).success).toBe(false);
    }
  });
});
