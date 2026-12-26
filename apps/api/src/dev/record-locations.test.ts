import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Размещения записи для карточки (жучок №79, задача №60672, 16.10.2026).
 * Без базы: проверяем запрос и разбор строк; живой запрос —
 * test/record-locations.test.ts.
 */
const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('./project-access.js', () => ({
  projectVisibilitySql: (project: string, user: string) => `project_acl_visible(${project}, ${user})`,
}));
import { recordLocations } from './record-locations.js';

beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValue({ rows: [] });
});

describe('размещения записи', () => {
  it('отдаёт все доски записи — первичную первой, без архивных', async () => {
    query.mockResolvedValueOnce({ rows: [
      { boardId: '104', boardName: 'Релиз версии 3.3.0 - Dogma', columnId: '433', columnName: 'В работе', isPrimary: true, projectName: 'Dogma' },
      { boardId: '120', boardName: 'Релиз версии X.X.X', columnId: '501', columnName: 'Бэклог', isPrimary: false, projectName: null },
    ] });

    const list = await recordLocations(7);

    expect(list).toEqual([
      { boardId: 104, boardName: 'Релиз версии 3.3.0 - Dogma', columnId: 433, columnName: 'В работе', isPrimary: true, projectName: 'Dogma' },
      { boardId: 120, boardName: 'Релиз версии X.X.X', columnId: 501, columnName: 'Бэклог', isPrimary: false, projectName: null },
    ]);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain('b.archived_at IS NULL');
    expect(sql).toContain('ORDER BY l.is_primary DESC, l.board_id');
    expect(params).toEqual([7, 1]);
  });

  it('с viewer прячет доски закрытых для него проектов', async () => {
    await recordLocations(7, { userId: 81 });

    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain('project_acl_visible(b.project_id, $3)');
    expect(params).toEqual([7, 1, 81]);
  });

  it('запись ни на одной доске — пустой список', async () => {
    await expect(recordLocations(7)).resolves.toEqual([]);
  });
});
