import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listTrash, listTrashTypes } from './trash.js';

const query = vi.hoisted(() => vi.fn());
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../events.js', () => ({}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 4 }));
vi.mock('../records-trash-log.js', () => ({}));
vi.mock('../permissions.js', () => ({ fieldRuleCache: () => vi.fn() }));
vi.mock('../record-rights.js', () => ({}));
vi.mock('../dev/project-access.js', () => ({ readScopeOf: async () => ({ hiddenIds: [17] }) }));
vi.mock('../crm/meetings.js', () => ({}));
vi.mock('./rights.js', () => ({}));
vi.mock('./assignees.js', () => ({ assigneesOfMany: vi.fn() }));
vi.mock('./scope.js', () => ({
  LIST_SELECT: 'SELECT r.* FROM records r JOIN object_types ot ON ot.id=r.object_type_id',
  recordSelectForViewer: (select: string) => select,
  recordReadScopeSql: (_: unknown, params: unknown[], scope: { hiddenIds: number[] }) =>
    ' AND r.id <> ALL($' + params.push(scope.hiddenIds) + '::bigint[])',
}));

function firstQuery() {
  const call = query.mock.calls[0];
  if (!call) throw new Error('Ожидался запрос к корзине');
  return call;
}

const viewer = { userId: 7, role: 'member' as const, isStaff: true };
beforeEach(() => { query.mockReset().mockResolvedValue({ rows: [] }); });

describe('поиск по всей корзине', () => {
  it('ограничивает названия, типы и видимость до отбора страницы и передаёт спецсимволы буквально', async () => {
    const q = "100%_\\'"; const at = '2026-03-20T14:01:00.001567Z';
    await listTrash(viewer, { q, type: 'task', before: { at, id: 45 }, limit: 30 });
    const [sql, params] = firstQuery();
    const head = sql.slice(0, sql.indexOf('ORDER BY r.deleted_at'));
    expect(head).toContain('r.id <> ALL($2::bigint[])');
    expect(head).toContain('ot.key');
    expect(head).toContain('strpos(');
    expect(head).not.toContain(q);
    expect(params).toEqual([4, [17], 'task', q, at, 45, 30]);
  });
  it.each(['AVA-137', '№ 137', '#137', '137'])('сопоставляет номер %s', async q => {
    await listTrash(viewer, { q });
    expect(firstQuery()[1]).toEqual([4, [17], q, 137, 200]);
  });
  it('не перекладывает слишком большой номер на преобразование bigint', async () => {
    const q = '9999999999999999999999999';
    await listTrash(viewer, { q });
    expect(firstQuery()[1]).toEqual([4, [17], q, 200]);
  });
  it('берёт типы только из видимых удалённых записей независимо от страницы', async () => {
    await listTrashTypes(viewer);
    const [sql, params] = firstQuery();
    expect(sql).toContain('SELECT DISTINCT');
    expect(sql).toContain('r.account_id=$1');
    expect(sql).toContain('r.deleted_at IS NOT NULL');
    expect(sql).toContain('r.id <> ALL($2::bigint[])');
    expect(sql).not.toContain('LIMIT');
    expect(params).toEqual([4, [17]]);
  });
});
