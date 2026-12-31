import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../dev/project-access.js', () => ({ readScopeOf: async () => ({}) }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../permissions.js', () => ({ hiddenFieldForMemberSql: () => 'false' }));

import { getChronicle } from '../chronicle.js';

const OWNER: Viewer = { userId: 1, role: 'owner', isStaff: true };

function executedSqls(): string[] {
  return mocks.query.mock.calls.map(([sql]) => String(sql));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('#618 хроника: исключает записи в Корзине (r.deleted_at IS NULL) во всех запросах', () => {
  it('лента, total, typeCounts и objectTypeCounts фильтруют r.deleted_at IS NULL без поиска и при поиске', async () => {
    await getChronicle(OWNER, { limit: 50 });
    const feedSqls = executedSqls().filter((s) => s.includes('FROM record_actions a'));
    expect(feedSqls.length).toBeGreaterThanOrEqual(4);
    for (const sql of feedSqls) {
      expect(sql).toContain('r.deleted_at IS NULL');
    }

    mocks.query.mockClear();
    await getChronicle(OWNER, { limit: 50, q: 'удалённая запись' });
    const searchSqls = executedSqls().filter((s) => s.includes('FROM record_actions a'));
    expect(searchSqls.length).toBeGreaterThanOrEqual(4);
    for (const sql of searchSqls) {
      expect(sql).toContain('r.deleted_at IS NULL');
      expect(sql).toContain('FROM records WHERE account_id = $1 AND deleted_at IS NULL AND title ILIKE');
    }
  });
});

describe('#617 хроника: фильтр по автору, «Только моё» и поиск q учитывают отображаемого автора Planfix', () => {
  it('authorId (и «Только моё») исключает Planfix-комментарии с чужим payload.author и сверяет отображаемое имя', async () => {
    await getChronicle(OWNER, { limit: 50, authorId: 1 });
    const feedSqls = executedSqls().filter((s) => s.includes('FROM record_actions a'));
    expect(feedSqls.length).toBeGreaterThanOrEqual(4);
    for (const sql of feedSqls) {
      expect(sql).toContain("NOT (a.payload ? '_planfix'");
      expect(sql).toContain('AND a.author_id = $2)');
      expect(sql).toContain("a.payload->>'author'");
      expect(sql).toContain('FROM users tu WHERE tu.id = $2 AND tu.account_id = $1');
    }
    // SELECT тоже вычисляет отображаемый authorId, а не возвращает слепо владельца импорта.
    const itemsSql = feedSqls[0]!;
    expect(itemsSql).toContain('END AS "authorId"');
    // Явный кириллический translate + сворачивание Ё/ё → е (независимо от LC_CTYPE=C).
    expect(itemsSql).toContain("'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯё'");
    expect(itemsSql).toContain("'абвгдеежзийклмнопрстуфхцчшщъыьэюяе'");
  });

  it('поиск q ищет по payload.author для Planfix-комментариев и не матчит владельца импорта из a.author_id', async () => {
    await getChronicle(OWNER, { limit: 50, q: 'Иван Клиент' });
    const searchSqls = executedSqls().filter((s) => s.includes('FROM record_actions a'));
    expect(searchSqls.length).toBeGreaterThanOrEqual(4);
    for (const sql of searchSqls) {
      expect(sql).toContain("NOT (a.payload ? '_planfix'");
      expect(sql).toContain('AND a.author_id IN (SELECT id FROM users');
      expect(sql).toContain("ILIKE $2 ESCAPE '\\'");
      expect(sql).toContain("COALESCE(a.payload->>'author', '')");
    }
  });
});
