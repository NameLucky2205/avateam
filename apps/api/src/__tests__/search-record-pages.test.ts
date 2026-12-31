// DB-free unit tests for #588: global search indexes record_pages.plain and ignores stale _weeekDescription.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());
const withRecordActor = vi.hoisted(() => vi.fn(async (_actorId: number | null | undefined, fn: () => Promise<unknown>) => fn()));
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 7 }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../records/scope.js', () => ({ withRecordActor }));
vi.mock('../dev/project-access.js', () => ({ readScopeOf: async () => ({ hiddenIds: [] }) }));
vi.mock('../task-view-scope.js', () => ({
  resolveTaskViewScope: async () => ({ mode: 'all', userId: null }),
  taskViewScopeSql: () => '',
}));

import { searchRecords } from '../search.js';

const OWNER = { userId: 1, role: 'owner' as const, isStaff: true };
const MEMBER = { userId: 5, role: 'member' as const, isStaff: true };

const calls: Array<{ sql: string; params: unknown[] }> = [];

beforeEach(() => {
  calls.length = 0;
  withRecordActor.mockClear();
  query.mockReset();
  query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params: [...params] });
    return sql.includes('count(*)')
      ? { rows: [{ n: 0 }], rowCount: 1 }
      : { rows: [], rowCount: 0 };
  });
});

describe('searchRecords: актуальное описание из record_pages и отсечение старого Weeek (#588)', () => {
  it('ищет по record_pages.plain с account_id = $1 и в COUNT, и в основной выборке, классифицируя совпадение как fields', async () => {
    await searchRecords('техзадание', OWNER);
    expect(calls).toHaveLength(2);

    const { sql: countSql, params: countParams } = calls[0]!;
    const { sql: selectSql, params: selectParams } = calls[1]!;

    for (const sql of [countSql, selectSql]) {
      expect(sql).toContain('FROM record_pages rp');
      expect(sql).toContain('rp.account_id = $1');
      expect(sql).toContain("to_tsvector('russian', coalesce(rp.plain, '')) @@ websearch_to_tsquery('russian', $2)");
      // Старое _weeekDescription исключается, если у записи есть актуальная страница в record_pages.
      expect(sql).toContain("r.data ? '_weeekDescription'");
      expect(sql).toContain("coalesce(r.data, '{}'::jsonb) - '_weeekDescription'");
    }

    expect(selectSql).toContain("WHEN (r.search_vector @@ websearch_to_tsquery('russian', $2)");
    expect(selectSql).toContain("OR EXISTS (\n        SELECT 1 FROM record_pages rp");
    expect(selectSql).toContain("THEN 'fields'");
    expect(selectSql).toContain("ts_rank(setweight(to_tsvector('russian', coalesce(rp.plain, '')), 'B'), websearch_to_tsquery('russian', $2))");
    expect(countParams).toEqual([7, 'техзадание']);
    expect(selectParams).toEqual([7, 'техзадание', 30, 0]);
  });

  it('для member одновременно отсекает скрытые поля field_permissions и устаревший _weeekDescription', async () => {
    await searchRecords('секрет', MEMBER);
    const [countSql] = query.mock.calls[0] as [string, unknown[]];

    expect(countSql).toContain('field_permissions fp');
    expect(countSql).toContain("r.data ? '_weeekDescription'");
    expect(countSql).toContain("coalesce(r.data, '{}'::jsonb) - '_weeekDescription'");
    expect(countSql).toContain('FROM record_pages rp');
    expect(withRecordActor).toHaveBeenCalledWith(MEMBER.userId, expect.any(Function));
  });

  it('ограничивает длину поискового запроса до 200 символов и оборачивает выполнение в withRecordActor', async () => {
    const longQuery = `  ${'а'.repeat(260)}  `;
    await searchRecords(longQuery, OWNER);

    expect(withRecordActor).toHaveBeenCalledWith(OWNER.userId, expect.any(Function));
    expect(calls[0]!.params[1]).toBe('а'.repeat(200));
    expect(calls[1]!.params[1]).toBe('а'.repeat(200));
  });
});
