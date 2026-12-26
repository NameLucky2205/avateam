import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/records.js';

const mocks = vi.hoisted(() => ({
  legacyScope: true,
  query: vi.fn(async (_sql: string, _params: unknown[] = []) => ({ rows: [], rowCount: 0 })),
}));
vi.mock('../src/db.js', () => ({
  pool: { query: mocks.query },
  tx: async (fn: (db: { query: typeof mocks.query }) => unknown) => fn({ query: mocks.query }),
}));
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 7 }));
vi.mock('../src/user-timezone.js', () => ({ userTimezone: async () => 'Asia/Yakutsk' }));
vi.mock('../src/records.js', () => ({
  recordReadScopeSql: (viewer: Viewer, params: unknown[]) => {
    // В выпущенной версии owner/admin не добавляют параметры видимости записей.
    if (mocks.legacyScope && viewer.role !== 'member') return '';
    return `AND r.created_by = $${params.push(viewer.userId)}`;
  },
}));
vi.mock('../src/permissions.js', () => ({ fieldRuleCache: () => async () => [], applyFieldViewRules: vi.fn() }));
vi.mock('../src/calendar/model.js', () => ({ createMeeting: vi.fn(), getMeeting: vi.fn() }));

import { dismissCalendarSuggestion, listCalendarSuggestions } from '../src/calendar/suggestions.js';

/** Проверяем контракт pg: каждый переданный параметр используется и каждый $N связан. */
function expectBoundParameters(sql: string, params: unknown[]): void {
  const indexes = [...new Set([...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])))].sort((a, b) => a - b);
  expect(indexes).toEqual(params.map((_, index) => index + 1));
}

beforeEach(() => {
  mocks.legacyScope = true;
  mocks.query.mockClear();
});

describe('параметры личных решений по предложениям встреч', () => {
  for (const legacyScope of [true, false]) {
    for (const role of ['owner', 'admin', 'member'] as const) {
      for (const teamId of [undefined, 305]) {
        it(`${legacyScope ? 'выпущенная' : 'новая'} видимость, ${role}, ${teamId == null ? 'все команды' : 'команда'}`, async () => {
          mocks.legacyScope = legacyScope;
          const viewer: Viewer = { userId: 81, role, isStaff: true };
          expect(await listCalendarSuggestions(viewer, { teamId })).toEqual({ items: [], truncated: false });
          expect(mocks.query.mock.calls).toHaveLength(3);
          for (const [sql, params = []] of mocks.query.mock.calls) {
            expectBoundParameters(sql, params);
            const userIndex = Number(/d\.user_id = \$(\d+)/.exec(sql)?.[1]);
            expect(params[userIndex - 1]).toBe(viewer.userId);
            if (sql.includes('FROM records r') && teamId != null) {
              const teamIndex = Number(/r\.team_id = \$(\d+)/.exec(sql)?.[1]);
              expect(params[teamIndex - 1]).toBe(teamId);
              expect(userIndex).not.toBe(teamIndex);
            }
          }
        });
      }
    }
  }

  for (const role of ['owner', 'admin', 'member'] as const) {
    for (const source of ['record', 'comment'] as const) {
      it(`${role}: проверка конкретного ${source} не добавляет неиспользуемый параметр решения`, async () => {
        const viewer: Viewer = { userId: 81, role, isStaff: true };
        await expect(dismissCalendarSuggestion(viewer, `${source}:42`)).rejects.toMatchObject({ status: 404 });
        expect(mocks.query.mock.calls).toHaveLength(1);
        const [sql, params = []] = mocks.query.mock.calls[0]!;
        expectBoundParameters(sql, params);
        expect(sql).not.toContain('d.user_id');
        const alias = source === 'record' ? 'r' : 'a';
        const sourceIndex = Number(new RegExp(`AND ${alias}\\.id = \\$(\\d+)`).exec(sql)?.[1]);
        expect(params[sourceIndex - 1]).toBe(42);
      });
    }
  }
});
