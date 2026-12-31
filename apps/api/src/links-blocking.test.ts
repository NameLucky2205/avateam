// Запрет круговых блокировок в record_links и при склейке записей (GitLab #407).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const clientQuery = vi.fn();
  const poolQuery = vi.fn();
  const tx = vi.fn(async <T>(fn: (c: { query: typeof clientQuery }) => Promise<T>) => fn({ query: clientQuery }));
  const recordVisibleTo = vi.fn(async () => true);
  const isRecordAuditor = vi.fn(async () => false);
  const assertMayChangeTask = vi.fn(async () => undefined);
  const can = vi.fn(async () => true);
  const assertMayHandleTicket = vi.fn(async () => undefined);
  return { clientQuery, poolQuery, tx, recordVisibleTo, isRecordAuditor, assertMayChangeTask, can, assertMayHandleTicket };
});

vi.mock('./db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: mocks.tx,
}));
vi.mock('./records.js', () => ({
  recordVisibleTo: mocks.recordVisibleTo,
  isRecordAuditor: mocks.isRecordAuditor,
  assertMayChangeTask: mocks.assertMayChangeTask,
}));
vi.mock('./permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./permissions.js')>();
  return { ...actual, can: mocks.can };
});
vi.mock('./helpdesk/rights.js', () => ({
  assertMayHandleTicket: mocks.assertMayHandleTicket,
}));

const {
  BLOCKING_CYCLE_ERROR,
  addLink,
  blockingEdge,
  hasBlockingCycle,
  isBlockingLinkKind,
  transferBlockingLinksInTx,
} = await import('./links.js');

const VIEWER = { userId: 7, role: 'member' as const, isStaff: true };

describe('запрет круговых блокировок (#407)', () => {
  beforeEach(() => {
    mocks.clientQuery.mockReset();
    mocks.poolQuery.mockReset();
    mocks.tx.mockClear();
    mocks.recordVisibleTo.mockResolvedValue(true);
    mocks.isRecordAuditor.mockResolvedValue(false);
    mocks.assertMayChangeTask.mockReset().mockResolvedValue(undefined);
    mocks.can.mockReset().mockResolvedValue(true);
    mocks.assertMayHandleTicket.mockReset().mockResolvedValue(undefined);
  });

  it('нормализует направление блокировки для blocks и depends в едином графе', () => {
    expect(isBlockingLinkKind('blocks')).toBe(true);
    expect(isBlockingLinkKind('depends')).toBe(true);
    expect(isBlockingLinkKind('rel')).toBe(false);
    expect(isBlockingLinkKind('duplicate')).toBe(false);

    expect(blockingEdge(10, 20, 'blocks')).toEqual({ blockerId: 10, blockedId: 20 });
    expect(blockingEdge(20, 10, 'depends')).toEqual({ blockerId: 10, blockedId: 20 });
  });

  it('чистая проверка отклоняет прямые и смешанные циклы из 2 и 3 задач', () => {
    // 2 задачи: A blocks B → нельзя добавить B blocks A или A depends B
    const ab = [{ fromId: 1, toId: 2, kind: 'blocks' as const }];
    expect(hasBlockingCycle(ab, { fromId: 2, toId: 1, kind: 'blocks' })).toBe(true);
    expect(hasBlockingCycle(ab, { fromId: 1, toId: 2, kind: 'depends' })).toBe(true);
    // Повтор того же направления (идемпотентно или дублирующей стрелкой depends) — не цикл
    expect(hasBlockingCycle(ab, { fromId: 1, toId: 2, kind: 'blocks' })).toBe(false);
    expect(hasBlockingCycle(ab, { fromId: 2, toId: 1, kind: 'depends' })).toBe(false);

    // 3 задачи: A blocks B, C depends B (значит B blocks C) → цепочка A → B → C
    const chain = [
      { fromId: 1, toId: 2, kind: 'blocks' as const },
      { fromId: 3, toId: 2, kind: 'depends' as const },
    ];
    expect(hasBlockingCycle(chain, { fromId: 3, toId: 1, kind: 'blocks' })).toBe(true);
    expect(hasBlockingCycle(chain, { fromId: 1, toId: 3, kind: 'depends' })).toBe(true);
    // Ромб без цикла (A → B → C и A → C) допустим
    expect(hasBlockingCycle(chain, { fromId: 1, toId: 3, kind: 'blocks' })).toBe(false);
    expect(hasBlockingCycle(chain, { fromId: 3, toId: 1, kind: 'depends' })).toBe(false);
  });

  it('игнорирует rel/duplicate рёбра и корректно завершается при старом цикле в графе', () => {
    const relOnly = [{ fromId: 1, toId: 2, kind: 'rel' as const }];
    expect(hasBlockingCycle(relOnly, { fromId: 2, toId: 1, kind: 'blocks' })).toBe(false);

    // Уже существующий исторический цикл 2 ↔ 3 не должен зацикливать обход
    const legacyCycle = [
      { fromId: 2, toId: 3, kind: 'blocks' as const },
      { fromId: 3, toId: 2, kind: 'blocks' as const },
    ];
    expect(hasBlockingCycle(legacyCycle, { fromId: 1, toId: 2, kind: 'blocks' })).toBe(false);
    expect(hasBlockingCycle(legacyCycle, { fromId: 3, toId: 2, kind: 'blocks' })).toBe(true);
  });

  it('addLink с blocks/depends берёт advisory lock аккаунта и проверяет путь через UNION (без взрыва на ромбах)', async () => {
    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [] }) // advisory lock
      .mockResolvedValueOnce({ rows: [{ id: 10 }, { id: 20 }] }) // alive endpoints
      .mockResolvedValueOnce({ rows: [] }) // recursive CTE: no reverse path
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // INSERT
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 10, key: 'task' }, { id: 20, key: 'task' }] }) // endpoint types
      .mockResolvedValueOnce({ rows: [{ id: 1, fromId: 10, toId: 20, kind: 'blocks', otherId: 20, dir: 'out' }] })
      .mockResolvedValueOnce({ rows: [] });

    const links = await addLink(10, 20, 'blocks', VIEWER);
    expect(mocks.tx).toHaveBeenCalledTimes(1);
    expect(mocks.clientQuery.mock.calls[0]![0]).toContain('pg_advisory_xact_lock');
    expect(mocks.clientQuery.mock.calls[0]![0]).toContain('app.current_account');
    // Проверяем путь от blockedId=20 к blockerId=10 через UNION-дедупликацию reach(node_id)
    const cteSql = String(mocks.clientQuery.mock.calls[2]![0]);
    expect(cteSql).toContain('WITH RECURSIVE blocking_edges');
    expect(cteSql).toContain('deleted_at IS NULL');
    expect(cteSql).toMatch(/reach\(node_id\)\s+AS\s*\(\s*SELECT \$1::bigint\s+UNION\s+SELECT/s);
    expect(mocks.clientQuery.mock.calls[2]![1]).toEqual([20, 10]);
    expect(mocks.clientQuery.mock.calls[3]![0]).toContain('INSERT INTO record_links');
    expect(links).toHaveLength(1);
  });

  it('addLink с depends разворачивает направление проверки (blockedId=fromId, blockerId=toId)', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: 10, key: 'task' }, { id: 20, key: 'task' }] });
    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [] }) // advisory lock
      .mockResolvedValueOnce({ rows: [{ id: 10 }, { id: 20 }] }) // alive endpoints
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }); // cycle detected!

    await expect(addLink(10, 20, 'depends', VIEWER)).rejects.toMatchObject({
      status: 400,
      code: 'blocking_cycle',
      message: BLOCKING_CYCLE_ERROR,
    });
    // Для 10 depends 20: blockerId=20, blockedId=10 → ищем путь 10 → … → 20
    expect(mocks.clientQuery.mock.calls[2]![1]).toEqual([10, 20]);
    // Вставки не было
    expect(mocks.clientQuery).toHaveBeenCalledTimes(3);
    // Ошибка не раскрывает номера промежуточных задач
    expect(BLOCKING_CYCLE_ERROR).not.toMatch(/#\d+|AVA-\d+/);
  });

  it('addLink с rel не запускает проверку на цикл и идёт напрямую в pool', async () => {
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 10, key: 'task' }, { id: 20, key: 'task' }] }) // endpoint types
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // INSERT rel
      .mockResolvedValueOnce({ rows: [] }) // listLinks explicit
      .mockResolvedValueOnce({ rows: [] }); // listLinks derived

    await addLink(10, 20, 'rel', VIEWER);
    expect(mocks.tx).not.toHaveBeenCalled();
    expect(mocks.poolQuery.mock.calls[1]![0]).toContain('INSERT INTO record_links');
  });

  it('addLink отклоняет 404, если одна из записей успела уйти в корзину внутри транзакции', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: 10, key: 'task' }, { id: 20, key: 'task' }] });
    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [] }) // advisory lock
      .mockResolvedValueOnce({ rows: [{ id: 10 }] }); // only 1 alive

    await expect(addLink(10, 20, 'blocks', VIEWER)).rejects.toMatchObject({ status: 404 });
    expect(mocks.clientQuery).toHaveBeenCalledTimes(2);
  });

  it('transferBlockingLinksInTx (copy) берёт lock до чтения, переносит ацикличные связи и пропускает циклические', async () => {
    // Сливаем source=10 → target=20:
    //   • (10, 30, blocks) → (20, 30, blocks): путь 30 → 20 существует (цикл!) → пропускаем
    //   • (10, 20, blocks) → петля (20, 20) → пропускаем
    //   • (40, 10, blocks) → (40, 20, blocks): пути 20 → 40 нет → переносим
    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [] }) // advisory lock FIRST
      .mockResolvedValueOnce({
        rows: [
          { id: 1, fromId: 10, toId: 30, kind: 'blocks' },
          { id: 2, fromId: 10, toId: 20, kind: 'blocks' },
          { id: 3, fromId: 40, toId: 10, kind: 'blocks' },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }) // path 30 → 20 found → skip
      .mockResolvedValueOnce({ rows: [] }) // path 20 → 40 not found → ok
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // INSERT (40, 20, blocks)

    const moved = await transferBlockingLinksInTx({ query: mocks.clientQuery } as never, 10, 20, 'copy');
    expect(moved).toBe(1);
    expect(mocks.clientQuery.mock.calls[0]![0]).toContain('pg_advisory_xact_lock');
    expect(mocks.clientQuery.mock.calls[1]![0]).toContain('FROM record_links');
    expect(mocks.clientQuery.mock.calls[2]![1]).toEqual([30, 20]);
    expect(mocks.clientQuery.mock.calls[3]![1]).toEqual([20, 40]);
    expect(mocks.clientQuery.mock.calls[4]![1]).toEqual([40, 20, 'blocks']);
    // В режиме copy старые строки на source не удаляются
    expect(mocks.clientQuery.mock.calls.some(([sql]) => String(sql).includes('DELETE FROM record_links'))).toBe(false);
  });

  it('transferBlockingLinksInTx (move) снимает прямую связь source↔target и удаляет перенесённые/цикличные строки с source', async () => {
    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [] }) // advisory lock FIRST
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // DELETE direct source↔target
      .mockResolvedValueOnce({
        rows: [
          { id: 11, fromId: 10, toId: 30, kind: 'blocks' }, // cyclic → skip insert, delete old
          { id: 12, fromId: 40, toId: 10, kind: 'depends' }, // valid (blocker=20, blocked=40) → insert + delete old
        ],
      })
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }) // path 30 → 20 found → skip
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // DELETE id=11
      .mockResolvedValueOnce({ rows: [] }) // path 40 → 20 not found → ok
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // INSERT (40, 20, depends)
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // DELETE id=12

    const moved = await transferBlockingLinksInTx({ query: mocks.clientQuery } as never, 10, 20, 'move');
    expect(moved).toBe(1);
    expect(mocks.clientQuery.mock.calls[0]![0]).toContain('pg_advisory_xact_lock');
    expect(mocks.clientQuery.mock.calls[1]![0]).toContain('DELETE FROM record_links');
    expect(mocks.clientQuery.mock.calls[4]![1]).toEqual([11]);
    expect(mocks.clientQuery.mock.calls[6]![1]).toEqual([40, 20, 'depends']);
    expect(mocks.clientQuery.mock.calls[7]![1]).toEqual([12]);
  });
});
