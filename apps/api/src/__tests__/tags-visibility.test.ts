import { describe, expect, it, vi } from 'vitest';
const query = vi.hoisted(() => vi.fn(async (_sql: string, _params: unknown[]) => ({ rows: [] })));
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({ recordReadScopeSql: (_viewer: unknown, params: unknown[]) => `AND r.author_id = $${params.push(198)}` }));
import { listTags } from '../tags.js';
describe('счётчик меток и права (GitLab #182)', () => {
  it('member получает только доступные живые записи', async () => {
    await listTags({ userId: 198, role: 'member', isStaff: true });
    expect(query.mock.calls.at(-1)).toEqual([expect.stringContaining('AND r.deleted_at IS NULL AND r.author_id = $2'), [1, 198]]);
  });
  it('администратор сохраняет полный счёт для массового переименования и удаления', async () => {
    await listTags({ userId: 1, role: 'admin', isStaff: true });
    expect(query.mock.calls.at(-1)).toEqual([expect.not.stringContaining('AND r.deleted_at IS NULL'), [1]]);
  });
});
