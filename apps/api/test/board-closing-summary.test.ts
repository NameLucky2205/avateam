import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/records.js';

/*
 * GitLab #139: закрытая доска показывала «0» и пустые колонки, а итог
 * закрытия и перенос задач на другую доску на экран не попадали.
 * База здесь подменена: проверяем, что сводка закрытой доски несёт итог
 * и «куда ушли задачи» — и не называет досок, которых смотрящему не видно.
 */
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../src/db.js', () => ({
  pool: { query: mocks.query },
  tx: async (fn: (db: { query: typeof mocks.query }) => unknown) => fn({ query: mocks.query }),
}));
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 7, accountTimezone: async () => 'Asia/Yakutsk' }));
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

import { boardSummary } from '../src/dev/boards.js';

const viewer: Viewer = { userId: 81, role: 'member', isStaff: true };

const CLOSED_AT = '2026-10-21T02:00:00.000Z';
/** Доска 18 закрыта; 34 — видимая доска-получатель; доски 99 смотрящий не видит. */
const boards = [
  { id: 18, name: 'Релиз версии 3.0.0', projectId: null, closedAt: CLOSED_AT, cardCount: 1 },
  { id: 34, name: 'Спринт 2', projectId: null, closedAt: null, cardCount: 2 },
];
const columns = [
  { id: 10, boardId: 18, name: 'В работе', stage: 'active' },
  { id: 11, boardId: 18, name: 'Готово', stage: 'done' },
  { id: 20, boardId: 34, name: 'Бэклог', stage: 'backlog' },
];
const cards = [
  { id: 1, columnId: 11, estimate: 2, statusKey: 'done', statusActive: false },
  { id: 2, columnId: 10, estimate: 3, statusKey: 'cancelled', statusActive: false },
  { id: 3, columnId: 10, estimate: 5, statusKey: 'in_progress', statusActive: true },
  { id: 4, columnId: 10, estimate: 1, statusKey: 'in_progress', statusActive: true },
];

let snapshot: Record<string, unknown> | null = null;

beforeEach(() => {
  snapshot = null;
  mocks.query.mockReset();
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    // Сводка берёт одну доску и факты карточек, а не все доски и карточки целиком.
    if (sql.includes('AS "doneColumnIds"')) {
      const board = boards.find((b) => b.id === params[0]);
      return { rows: board ? [{
        id: board.id, closedAt: board.closedAt, startsOn: null, endsOn: null,
        doneColumnIds: columns.filter((c) => c.boardId === board.id && c.stage === 'done').map((c) => c.id),
      }] : [] };
    }
    if (sql.includes('boardCardFacts')) return { rows: cards };
    if (sql.includes('SELECT project_id AS')) return { rows: [{ projectId: null }] };
    if (sql.includes('AS "cardCount"')) return { rows: boards };
    if (sql.includes('WHERE board_id = ANY')) return { rows: columns };
    if (sql.includes('AS "subtaskPreview"')) return { rows: cards };
    if (sql.includes('FROM board_results')) return { rows: snapshot ? [snapshot] : [] };
    if (sql.includes('FROM record_locations') && sql.includes('is_primary')) {
      return { rows: [{ boardId: '34', cards: 1 }, { boardId: '99', cards: 1 }] };
    }
    return { rows: [], rowCount: 0 };
  });
});

describe('сводка закрытой доски (GitLab #139)', () => {
  it('закрытая «В архив» — без итога, со счётом карточек и досками, куда ушли задачи', async () => {
    const summary = await boardSummary(18, viewer);
    expect(summary).toMatchObject({ totalCards: 4, doneCards: 1, totalPoints: 11, donePoints: 2 });
    expect(summary.closing).toEqual({
      closedAt: CLOSED_AT,
      result: null,
      openCards: 2,
      cancelledCards: 1,
      // Доска 99 не видна смотрящему — её имени и числа в ответе нет.
      movedTo: [{ boardId: 34, name: 'Спринт 2', cards: 1 }],
    });
  });

  it('отменённая задача в «Готово» не становится выполненной; завершённая в рабочей колонке считается', async () => {
    const originalQuery = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, ...params: unknown[]) => {
      if (sql.includes('boardCardFacts')) return { rows: [
        { id: 1, columnId: 11, estimate: 3, statusKey: 'cancelled', statusActive: false },
        { id: 2, columnId: 10, estimate: 5, statusKey: 'done', statusActive: false },
      ] };
      return originalQuery(sql, ...params);
    });
    const summary = await boardSummary(18, viewer);
    expect(summary).toMatchObject({ totalCards: 2, doneCards: 1, totalPoints: 8, donePoints: 5 });
    expect(summary.closing).toMatchObject({ openCards: 0, cancelledCards: 1 });
  });

  it('закрытая «Закрыть спринт» — с итогом из снимка', async () => {
    snapshot = {
      plannedPoints: 11, donePoints: 2, plannedCards: 4, doneCards: 2, carriedCards: 2, goalAchieved: true,
    };
    const summary = await boardSummary(18, viewer);
    expect(summary.closing?.result).toEqual(snapshot);
    const read = mocks.query.mock.calls.find(([sql]) => String(sql).includes('FROM board_results'));
    expect(read?.[1]).toEqual([18, 7]);
  });

  it('очки отменённой задачи не попадают в сгорание через старый перенос в «Готово»', async () => {
    const originalQuery = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, ...params: unknown[]) => {
      if (sql.includes("a.payload->>'kind' = 'column_move'")) return { rows: [
        { recordId: 1, columnId: 11, at: new Date('2026-10-20T01:00:00Z') },
        { recordId: 2, columnId: 11, at: new Date('2026-10-20T02:00:00Z') },
      ] };
      return originalQuery(sql, ...params);
    });
    expect((await boardSummary(18, viewer)).burn).toEqual([{ date: '2026-10-20', done: 2 }]);
  });

  it('куда ушли задачи — только по карточкам, которые смотрящий видит на доске', async () => {
    await boardSummary(18, viewer);
    const read = mocks.query.mock.calls.find(([sql]) => String(sql).includes('is_primary AND board_id <>'));
    expect(read?.[1]).toEqual([7, [1, 2, 3, 4], 18]);
  });

  it('у открытой доски итога нет и лишних запросов тоже', async () => {
    const summary = await boardSummary(34, viewer);
    expect(summary.closing).toBeNull();
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes('FROM board_results'))).toBe(false);
  });

  it('сводка не перечитывает доску целиком: ни карточек с исполнителями, ни списка всех досок', async () => {
    // Аудит 22.10.2026: сводка звала boardCards и listBoards и на доске в 504
    // карточки упиралась в 504 Gateway Timeout — параллельно с самой доской.
    const summary = await boardSummary(34, viewer);
    expect(summary.totalCards).toBe(4);
    const sqls = mocks.query.mock.calls.map(([sql]) => String(sql));
    expect(sqls.some((sql) => sql.includes('AS "subtaskPreview"'))).toBe(false);
    expect(sqls.some((sql) => sql.includes('AS "cardCount"'))).toBe(false);
    // Права те же, что у карточек доски: условие чтения записей на месте.
    expect(sqls.find((sql) => sql.includes('boardCardFacts'))).toContain('r.author_id = $');
  });

  it('недоступная или архивная доска — 404, как у карточек', async () => {
    await expect(boardSummary(99, viewer)).rejects.toMatchObject({ status: 404 });
  });
});
