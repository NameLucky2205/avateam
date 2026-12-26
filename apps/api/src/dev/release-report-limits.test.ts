import { describe, expect, it, vi } from 'vitest';
import { getReleaseReport } from './release-report.js';

const query = vi.hoisted(() => vi.fn());
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({
  recordReadScopeSql: (_: unknown, params: unknown[]) => 'AND r.author_id = $' + params.push(14),
}));
vi.mock('./project-access.js', () => ({ readScopeOf: async () => ({}), notHiddenSql: () => 'TRUE' }));

describe('Итоги отчёта по релизам (#332)', () => {
  it.each(['v1', undefined])('считает все видимые задачи релиза %s, включая за пределами обеих таблиц', async (release) => {
    const items = Array.from({ length: 500 }, (_, id) => ({ id: id + 1, resolution: 'done' }));
    query.mockReset().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: items }).mockResolvedValueOnce({ rows: items })
      .mockResolvedValueOnce({ rows: [
        { resolution: 'done', total: '500' }, { resolution: 'duplicate', total: 3 },
        { resolution: null, total: '2' }, { resolution: 'other', total: 1 },
      ] });
    const report = await getReleaseReport({ release, projectId: 7 }, { userId: 14, role: 'member', isStaff: true });
    expect(report.broken).toHaveLength(500);
    expect(report.fixed).toHaveLength(500);
    expect(report.resolutions).toEqual({ done: 500, duplicate: 3, wont_do: 0, cannot_reproduce: 0, unset: 3 });
    const [sql, params] = query.mock.calls[4]!;
    expect(sql).toMatch(/foundInRelease.* OR .*fixedInRelease/s);
    expect(sql).toContain('r.author_id = $');
    expect(sql).toContain('r.project_id = $');
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(sql).not.toMatch(/LIMIT|UNION/);
    expect(params).toEqual(expect.arrayContaining([1, 7, 14]));
    expect(params.includes('v1')).toBe(release !== undefined);
  });

  it('без ограничения одна и та же задача в двух списках учитывается один раз', async () => {
    const row = { id: 1, resolution: 'done' };
    query.mockReset().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [row] }).mockResolvedValueOnce({ rows: [row] });
    const report = await getReleaseReport({}, { userId: 14, role: 'member', isStaff: true });
    expect(report.resolutions.done).toBe(1);
    // Четыре запроса отчёта и один — ключи проектов задач обоих списков.
    expect(query).toHaveBeenCalledTimes(5);
    expect(String(query.mock.calls[4]![0])).toContain('pc.task_key');
  });
});
