import { describe, expect, it, vi } from 'vitest';

vi.mock('./metamodel.js', () => ({ accountId: async () => 1 }));

import { JOURNAL_KINDS, listActivityJournal } from './user-activity-journal.js';
import type { Db } from './db.js';
import type { Viewer } from './records.js';

const ADMIN: Viewer = { userId: 1, role: 'admin', isStaff: true };

describe('listActivityJournal — фильтрация истёкших сессий (#634)', () => {
  it('исключает истёкшие сессии браузера (s.expires_at > now()) в выборке событий и сводке', async () => {
    const sqlCalls: string[] = [];
    const fakeDb: Db = {
      query: vi.fn(async (sql: string) => {
        sqlCalls.push(sql);
        if (sql.includes('SELECT min(occurred_at)')) return { rows: [{ at: null }], rowCount: 1 } as never;
        if (sql.includes('AS tz')) return { rows: [{ tz: 'UTC' }], rowCount: 1 } as never;
        return { rows: [], rowCount: 0 } as never;
      }) as unknown as Db['query'],
    };

    const from = new Date('2026-12-01T00:00:00Z');
    const to = new Date('2026-12-02T00:00:00Z');
    await listActivityJournal(
      ADMIN,
      { from, to, kinds: [...JOURNAL_KINDS], limit: 50, summary: true },
      fakeDb,
    );

    const sessionQueries = sqlCalls.filter((sql) => sql.includes('FROM sessions s'));
    // И запрос items, и запрос summary используют JOURNAL_CTE с выборкой из sessions.
    expect(sessionQueries).toHaveLength(2);
    for (const sql of sessionQueries) {
      expect(sql).toMatch(/FROM sessions s JOIN target u ON u\.id=s\.user_id\s+WHERE s\.account_id=\$1 AND s\.created_at>=\$3 AND s\.created_at<\$4 AND s\.expires_at>now\(\)/);
    }
  });
});
