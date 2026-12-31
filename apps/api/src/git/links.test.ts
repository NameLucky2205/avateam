// Юнит-тесты переноса связей с кодом moveGitLinks (GitLab #644, #645):
//   - при совпадении коммита переносится resolving = t.resolving OR s.resolving и метаданные;
//   - короткий (7 знаков) и полный (40 знаков) SHA одного коммита сливаются в одну строку с длинным SHA;
//   - префиксное сопоставление действует только для kind = 'commit', не для MR и веток.
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { moveGitLinks } from './links.js';

interface FakeGitLinkRow {
  id: number;
  account_id: number;
  record_id: number;
  repo_id: number;
  kind: 'commit' | 'branch' | 'mr';
  ref: string;
  title: string;
  author: string | null;
  agent: string | null;
  agent_user_id: number | null;
  created_by: number | null;
  source: 'webhook' | 'manual' | 'agent' | 'migration';
  state: 'opened' | 'draft' | 'merged' | 'closed' | null;
  target_branch: string | null;
  head_sha: string | null;
  landed_at: Date | null;
  landed_event_id: number | null;
  notified_at: Date | null;
  missing: boolean;
  legacy: unknown;
  resolving: boolean;
}

const sameLink = (s: FakeGitLinkRow, t: FakeGitLinkRow): boolean => {
  if (s.account_id !== t.account_id || s.repo_id !== t.repo_id || s.kind !== t.kind) return false;
  if (s.ref === t.ref) return true;
  if (s.kind !== 'commit') return false;
  return t.ref.startsWith(s.ref) || s.ref.startsWith(t.ref);
};

/**
 * In-memory исполнитель 3 SQL-шагов moveGitLinks, строго проверяющий структуру
 * каждого запроса и применяющий ту же семантику к таблице git_links.
 */
function createFakeClient(initial: FakeGitLinkRow[]) {
  const rows: FakeGitLinkRow[] = initial.map((r) => ({ ...r }));
  const calls: Array<{ sql: string; params: unknown[] }> = [];

  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    const [sourceId, targetId] = params as [number, number];

    if (sql.includes('WITH matched AS') && sql.includes('UPDATE git_links t')) {
      const targetRows = rows.filter((r) => r.record_id === targetId);
      const sourceRows = rows.filter((r) => r.record_id === sourceId);
      const byTarget = new Map<number, FakeGitLinkRow[]>();
      for (const s of sourceRows) {
        const candidates = targetRows
          .filter((t) => sameLink(s, t))
          .sort((a, b) =>
            Number(b.ref === s.ref) - Number(a.ref === s.ref)
            || b.ref.length - a.ref.length
            || a.id - b.id);
        const best = candidates[0];
        if (!best) continue;
        byTarget.set(best.id, [...(byTarget.get(best.id) ?? []), s]);
      }
      for (const [tgtId, srcs] of byTarget.entries()) {
        const t = rows.find((r) => r.id === tgtId)!;
        const longestRef = [...srcs].sort((a, b) => b.ref.length - a.ref.length || a.id - b.id)[0]!.ref;
        const hasDup = rows.some((dup) =>
          dup.record_id === t.record_id && dup.repo_id === t.repo_id
          && dup.kind === t.kind && dup.ref === longestRef && dup.id !== t.id);
        if (t.kind === 'commit' && longestRef.length > t.ref.length && !hasDup) t.ref = longestRef;
        const firstTitle = srcs.find((s) => s.title !== '')?.title ?? '';
        if (t.title === '') t.title = firstTitle;
        t.author = t.author ?? srcs.find((s) => s.author != null)?.author ?? null;
        t.agent = t.agent ?? srcs.find((s) => s.agent != null)?.agent ?? null;
        t.agent_user_id = t.agent_user_id ?? srcs.find((s) => s.agent_user_id != null)?.agent_user_id ?? null;
        t.created_by = t.created_by ?? srcs.find((s) => s.created_by != null)?.created_by ?? null;
        if (srcs.some((s) => s.source === 'webhook')) t.source = 'webhook';
        if (t.state === 'merged' || srcs.some((s) => s.state === 'merged')) t.state = 'merged';
        else t.state = t.state ?? srcs.find((s) => s.state != null)?.state ?? null;
        t.target_branch = t.target_branch ?? srcs.find((s) => s.target_branch != null)?.target_branch ?? null;
        t.head_sha = t.head_sha ?? srcs.find((s) => s.head_sha != null)?.head_sha ?? null;
        const landedAts = [t.landed_at, ...srcs.map((s) => s.landed_at)].filter((d): d is Date => d != null);
        t.landed_at = landedAts.length ? new Date(Math.min(...landedAts.map((d) => d.getTime()))) : null;
        const landedIds = [t.landed_event_id, ...srcs.map((s) => s.landed_event_id)].filter((n): n is number => n != null);
        t.landed_event_id = landedIds.length ? Math.min(...landedIds) : null;
        const notifiedAts = srcs.map((s) => s.notified_at).filter((d): d is Date => d != null);
        t.notified_at = t.notified_at ?? (notifiedAts.length ? new Date(Math.min(...notifiedAts.map((d) => d.getTime()))) : null);
        t.missing = t.missing && srcs.every((s) => s.missing);
        t.legacy = t.legacy ?? srcs.find((s) => s.legacy != null)?.legacy ?? null;
        t.resolving = t.resolving || srcs.some((s) => s.resolving);
      }
      return { rowCount: byTarget.size, rows: [] };
    }

    if (sql.includes('UPDATE git_links s SET record_id = $2')) {
      let moved = 0;
      const targetSnapshot = rows.filter((r) => r.record_id === targetId);
      for (const s of rows.filter((r) => r.record_id === sourceId)) {
        if (!targetSnapshot.some((t) => sameLink(s, t))) {
          s.record_id = targetId;
          moved++;
        }
      }
      return { rowCount: moved, rows: [] };
    }

    if (sql.includes('DELETE FROM git_links s')) {
      const targetSnapshot = rows.filter((r) => r.record_id === targetId);
      let deleted = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        const s = rows[i]!;
        if (s.record_id === sourceId && targetSnapshot.some((t) => sameLink(s, t))) {
          rows.splice(i, 1);
          deleted++;
        }
      }
      return { rowCount: deleted, rows: [] };
    }

    throw new Error(`Unexpected SQL: ${sql}`);
  });

  return { client: { query } as unknown as pg.PoolClient, rows, calls };
}

const makeRow = (over: Partial<FakeGitLinkRow> & Pick<FakeGitLinkRow, 'id' | 'record_id' | 'ref'>): FakeGitLinkRow => ({
  account_id: 1,
  repo_id: 7,
  kind: 'commit',
  title: '',
  author: null,
  agent: null,
  agent_user_id: null,
  created_by: null,
  source: 'manual',
  state: null,
  target_branch: null,
  head_sha: null,
  landed_at: null,
  landed_event_id: null,
  notified_at: null,
  missing: false,
  legacy: null,
  resolving: false,
  ...over,
});

const FULL_SHA = '9ef7d92e7c5f1d2a3b4c5d6e7f8091a2b3c4d5e6';
const SHORT_SHA = FULL_SHA.slice(0, 7);

describe('moveGitLinks (#644, #645)', () => {
  it('не выполняет запросов, если sourceId === targetId', async () => {
    const { client, calls } = createFakeClient([]);
    await moveGitLinks(client, 10, 10);
    expect(calls).toHaveLength(0);
  });

  it('SQL содержит слияние resolving OR, выбор более длинного SHA и префиксный матчинг только для commit', async () => {
    const { client, calls } = createFakeClient([]);
    await moveGitLinks(client, 10, 20);
    expect(calls).toHaveLength(3);

    const [mergeQ, moveQ, deleteQ] = calls;
    expect(mergeQ!.params).toEqual([10, 20]);
    expect(mergeQ!.sql).toContain('resolving = t.resolving OR m.s_resolving');
    expect(mergeQ!.sql).toContain("s.kind = 'commit' AND (left(t.ref, length(s.ref)) = s.ref OR left(s.ref, length(t.ref)) = t.ref)");
    expect(mergeQ!.sql).toContain("WHEN t.kind = 'commit' AND length(m.s_ref) > length(t.ref)");
    expect(mergeQ!.sql).toContain('bool_or(s_resolving)');
    expect(mergeQ!.sql).toContain('author = COALESCE(t.author, m.s_author)');
    expect(mergeQ!.sql).toContain('agent = COALESCE(t.agent, m.s_agent)');
    expect(mergeQ!.sql).toContain("source = CASE WHEN m.has_webhook THEN 'webhook' ELSE t.source END");

    expect(moveQ!.params).toEqual([10, 20]);
    expect(moveQ!.sql).toContain("s.kind = 'commit' AND (left(t.ref, length(s.ref)) = s.ref OR left(s.ref, length(t.ref)) = t.ref)");

    expect(deleteQ!.params).toEqual([10, 20]);
    expect(deleteQ!.sql).toContain('DELETE FROM git_links s');
  });

  it('#645: при совпадении коммита сохраняет resolving=true и недостающие метаданные из исходной задачи', async () => {
    const landedAt = new Date('2026-12-20T10:00:00Z');
    const notifiedAt = new Date('2026-12-20T09:00:00Z');
    const { client, rows } = createFakeClient([
      makeRow({
        id: 1, record_id: 10, ref: FULL_SHA, resolving: true, source: 'webhook',
        title: 'Fixes QA-TEST A', author: 'dev', agent: 'Claude', agent_user_id: 99,
        landed_at: landedAt, landed_event_id: 500, notified_at: notifiedAt, missing: false,
      }),
      makeRow({
        id: 2, record_id: 20, ref: FULL_SHA, resolving: false, source: 'manual',
        title: '', author: null, agent: null, missing: true,
      }),
    ]);

    await moveGitLinks(client, 10, 20);

    const targetRows = rows.filter((r) => r.record_id === 20);
    expect(targetRows).toHaveLength(1);
    expect(targetRows[0]).toMatchObject({
      id: 2,
      ref: FULL_SHA,
      resolving: true,
      source: 'webhook',
      title: 'Fixes QA-TEST A',
      author: 'dev',
      agent: 'Claude',
      agent_user_id: 99,
      landed_at: landedAt,
      landed_event_id: 500,
      notified_at: notifiedAt,
      missing: false,
    });
    expect(rows.filter((r) => r.record_id === 10)).toHaveLength(0);
  });

  it('#644: 7-значный SHA в источнике и 40-значный в цели сливаются в одну связь с полным SHA', async () => {
    const { client, rows } = createFakeClient([
      makeRow({ id: 1, record_id: 10, ref: SHORT_SHA, resolving: true, title: 'Короткая ссылка' }),
      makeRow({ id: 2, record_id: 20, ref: FULL_SHA, resolving: false, title: '' }),
    ]);

    await moveGitLinks(client, 10, 20);

    const targetRows = rows.filter((r) => r.record_id === 20);
    expect(targetRows).toHaveLength(1);
    expect(targetRows[0]).toMatchObject({
      id: 2,
      ref: FULL_SHA,
      resolving: true,
      title: 'Короткая ссылка',
    });
    expect(rows.filter((r) => r.record_id === 10)).toHaveLength(0);
  });

  it('#644: 40-значный SHA в источнике и 7-значный в цели повышают хеш цели до полного без дубля', async () => {
    const { client, rows } = createFakeClient([
      makeRow({ id: 1, record_id: 10, ref: FULL_SHA, resolving: true, title: 'Полная ссылка' }),
      makeRow({ id: 2, record_id: 20, ref: SHORT_SHA, resolving: false, title: 'Заголовок цели' }),
    ]);

    await moveGitLinks(client, 10, 20);

    const targetRows = rows.filter((r) => r.record_id === 20);
    expect(targetRows).toHaveLength(1);
    expect(targetRows[0]).toMatchObject({
      id: 2,
      ref: FULL_SHA,
      resolving: true,
      title: 'Заголовок цели',
    });
    expect(rows.filter((r) => r.record_id === 10)).toHaveLength(0);
  });

  it('не путает MR !1 и MR !12, сохраняет resolving у совпадающего MR и не сливает разные репозитории', async () => {
    const { client, rows } = createFakeClient([
      makeRow({ id: 1, record_id: 10, repo_id: 7, kind: 'mr', ref: '12', resolving: true, state: 'opened' }),
      makeRow({ id: 2, record_id: 10, repo_id: 7, kind: 'mr', ref: '1', resolving: true, state: 'merged' }),
      makeRow({ id: 3, record_id: 20, repo_id: 7, kind: 'mr', ref: '1', resolving: false, state: 'opened' }),
      makeRow({ id: 4, record_id: 10, repo_id: 8, kind: 'commit', ref: SHORT_SHA, resolving: true }),
      makeRow({ id: 5, record_id: 20, repo_id: 7, kind: 'commit', ref: FULL_SHA, resolving: false }),
    ]);

    await moveGitLinks(client, 10, 20);

    const targetRows = rows.filter((r) => r.record_id === 20);
    expect(targetRows).toHaveLength(4);
    expect(targetRows.find((r) => r.kind === 'mr' && r.ref === '1')).toMatchObject({ resolving: true, state: 'merged' });
    expect(targetRows.find((r) => r.kind === 'mr' && r.ref === '12')).toMatchObject({ resolving: true, state: 'opened' });
    expect(targetRows.find((r) => r.kind === 'commit' && r.repo_id === 7)?.ref).toBe(FULL_SHA);
    expect(targetRows.find((r) => r.kind === 'commit' && r.repo_id === 8)?.ref).toBe(SHORT_SHA);
  });
});
