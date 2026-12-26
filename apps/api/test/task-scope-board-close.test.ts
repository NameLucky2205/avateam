import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/records.js';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../src/db.js', () => ({
  pool: { query: mocks.query },
  tx: async (fn: (db: { query: typeof mocks.query }) => unknown) => fn({ query: mocks.query }),
}));
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 7, accountTimezone: async () => 'Etc/UTC' }));
vi.mock('../src/records.js', () => ({
  recordReadScopeSql: (_viewer: Viewer, params: unknown[]) => `AND r.author_id = $${params.push(81)}`,
  setStatusInTransaction: vi.fn(),
}));
vi.mock('../src/dev/project-access.js', () => ({
  projectVisibilitySql: (_field: string, param: string) => `${param} > 0`,
  readScopeOf: async () => ({ hiddenIds: [] }),
  notHiddenSql: () => 'TRUE',
  assertProjectAccess: async () => undefined,
}));

import { boardCards, closeBoard } from '../src/dev/boards.js';

const viewer: Viewer = { userId: 81, role: 'member', isStaff: true };
const cards = [
  { id: 1, columnId: 10, estimate: 2, statusActive: true },
  { id: 2, columnId: 10, estimate: 3, statusActive: true },
  { id: 3, columnId: 11, estimate: 5, statusActive: false },
];
const boards = [33, 34].map(id => ({ id, name: `Sprint ${id}`, projectId: null, closedAt: null, cardCount: 3 }));
const columns = [
  { id: 10, boardId: 33, name: 'Work', stage: 'active' },
  { id: 11, boardId: 33, name: 'Done', stage: 'done' },
  { id: 20, boardId: 34, name: 'Backlog', stage: 'backlog' },
];

beforeEach(() => {
  mocks.query.mockReset();
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    mocks.query.mock.calls.at(-1)![1] = [...params];
    if (sql.includes('AS "doneColumnIds"')) {
      return { rows: [{ id: params[0], closedAt: null, startsOn: null, endsOn: null, doneColumnIds: [11] }] };
    }
    if (sql.includes('boardCardFacts')) return { rows: sql.includes('task_executor') ? cards.slice(0, 1) : cards };
    if (sql.includes('SELECT project_id AS')) return { rows: [{ projectId: null }] };
    // Право закрыть спринт (GitLab #133): смотрящий — создатель доски.
    if (sql.includes('AS "createdBy"')) return { rows: [{ createdBy: 81, projectId: null, ownerId: null }] };
    if (sql.includes('AS "cardCount"')) return { rows: boards };
    if (sql.includes('WHERE board_id = ANY')) return { rows: columns };
    if (sql.includes('AS "subtaskPreview"')) {
      return { rows: sql.includes('task_executor') ? cards.slice(0, 1) : cards };
    }
    if (sql.includes('INSERT INTO board_results')) return { rows: [{
      boardId: params[0], closedAt: new Date(), plannedPoints: params[3], donePoints: params[4],
      plannedCards: params[5], doneCards: params[6], carriedCards: params[7], goalAchieved: params[8],
    }] };
    if (sql.includes('FROM board_columns c JOIN boards')) return { rows: [{ boardId: 34, projectId: null, statusKey: null }] };
    if (sql.includes('SELECT closed_at AS')) return { rows: [{ closedAt: null }] };
    if (sql.includes('FROM records WHERE id=')) return { rows: [{ id: params[0] }], rowCount: 1 };
    if (sql.includes('SELECT is_primary AS')) return { rows: [{ isPrimary: false }] };
    return { rows: [], rowCount: 1 };
  });
});

describe('личный срез не меняет закрытие спринта', () => {
  it('member видит свою карточку, но закрывает полный доступный спринт и переносит всю незавершённую работу', async () => {
    // Личный срез — явным выбором: без параметра на досках «все» (GitLab #148).
    expect((await boardCards(33, viewer, { taskScope: 'mine' })).map(card => card.id)).toEqual([1]);
    mocks.query.mockClear();
    const result = await closeBoard(33, viewer.userId, 34, null, viewer);
    expect(result).toMatchObject({
      plannedCards: 3, plannedPoints: 10, doneCards: 1, donePoints: 5, carriedCards: 2,
    });
    const moves = mocks.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO record_locations'));
    expect(moves.map(([, params]) => params[1])).toEqual([1, 2]);
    expect(moves.every(([, params]) => params[2] === 34)).toBe(true);
    // Карточки целиком и факты для сводки — оба полным спринтом, без личного среза.
    const reads = mocks.query.mock.calls.filter(([sql]) => sql.includes('AS "subtaskPreview"') || sql.includes('boardCardFacts'));
    expect(reads).toHaveLength(2);
    expect(reads.every(([sql]) => !sql.includes('task_executor'))).toBe(true);
    for (const [sql, params] of mocks.query.mock.calls) {
      const indexes = [...new Set([...sql.matchAll(/\$(\d+)/g)].map(match => Number(match[1])))].sort((a, b) => a - b);
      expect(indexes, sql).toEqual(params.map((_, index) => index + 1));
    }
  });
});
