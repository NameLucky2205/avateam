import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Закрытие подзадач по согласию closeChildren (жучок №226) оставляет в их
 * ленте «закрыта вместе с родительской #…» (GitLab #116): сервер передаёт
 * cascadeFrom — номер того, вместе с кем закрывают. Без базы: SQL подменён.
 */
const mocks = vi.hoisted(() => ({
  setStatusInTransaction: vi.fn<(c: unknown, id: number, ...rest: unknown[]) => Promise<void>>(async () => undefined),
  query: vi.fn(),
  tx: vi.fn(),
  assertMayChangeTask: vi.fn(async () => undefined),
  can: vi.fn(async () => true),
  assertMayHandleTicket: vi.fn(async () => undefined),
  assertMeetingCrmEditor: vi.fn(async () => undefined),
  withRecordActor: vi.fn(async (_actorId: number | null | undefined, fn: () => Promise<unknown>) => fn()),
}));

vi.mock('../db.js', () => {
  const client = { query: mocks.query };
  mocks.tx.mockImplementation(async (fn: (c: unknown) => Promise<unknown>) => fn(client));
  return { pool: client, tx: mocks.tx };
});
vi.mock('../records.js', () => ({
  assertMayChangeTask: mocks.assertMayChangeTask,
  recordReadScopeSql: () => '',
  setStatusInTransaction: mocks.setStatusInTransaction,
}));
vi.mock('../records/scope.js', () => ({
  withRecordActor: mocks.withRecordActor,
}));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../helpdesk/rights.js', () => ({ assertMayHandleTicket: mocks.assertMayHandleTicket }));
vi.mock('../crm/meetings.js', () => ({ assertMeetingCrmEditor: mocks.assertMeetingCrmEditor }));

import { setStatusClosingChildren } from '../records-open-children.js';

const VIEWER = { userId: 5, role: 'owner' as const, isStaff: true };
/** Дерево: 10 → 11 → 12. Все задачи, открыты. */
const CHILDREN: Record<number, number[]> = { 10: [11], 11: [12], 12: [] };

beforeEach(() => {
  mocks.setStatusInTransaction.mockReset().mockResolvedValue(undefined);
  mocks.tx.mockClear();
  mocks.assertMayChangeTask.mockReset().mockResolvedValue(undefined);
  mocks.can.mockReset().mockResolvedValue(true);
  mocks.assertMayHandleTicket.mockReset().mockResolvedValue(undefined);
  mocks.assertMeetingCrmEditor.mockReset().mockResolvedValue(undefined);
  mocks.withRecordActor.mockClear();
  mocks.query.mockReset();
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('"targetActive"')) {
      return { rows: [{ typeKey: 'task', currentActive: true, targetActive: false, accountId: 1 }] };
    }
    if (sql.includes('WHERE r.parent_id = $1')) {
      const kids = CHILDREN[Number(params[0])] ?? [];
      return { rows: kids.map((id) => ({ id, title: `#${id}`, typeKey: 'task', statusSetId: 1, visible: true })) };
    }
    return { rows: [] };
  });
});

describe('closeChildren оставляет след каскада в ленте подзадач (GitLab #116)', () => {
  it('каждая подзадача закрывается с cascadeFrom своего родителя, сама запись — без него', async () => {
    await setStatusClosingChildren(10, 'done', VIEWER, { closeChildren: true });
    const calls = mocks.setStatusInTransaction.mock.calls as unknown as Array<[unknown, number, string, number, { cascadeFrom?: number }]>;
    const byId = new Map(calls.map(([, id, , , opts]) => [id, opts.cascadeFrom]));
    expect(byId.get(12)).toBe(11);
    expect(byId.get(11)).toBe(10);
    expect(byId.get(10)).toBeUndefined();
    // Сначала подзадачи подзадач, затем подзадачи, затем сама запись.
    expect(calls.map(([, id]) => id)).toEqual([12, 11, 10]);
    expect(mocks.withRecordActor).toHaveBeenCalledWith(VIEWER.userId, expect.any(Function));
  });

  it('тихий режим пакета сохраняется у родителя и всех потомков', async () => {
    await setStatusClosingChildren(10, 'done', VIEWER, { closeChildren: true, silent: true });
    const calls = mocks.setStatusInTransaction.mock.calls as unknown as Array<[unknown, number, string, number, { silent?: boolean }]>;
    expect(calls.map(([, id, , , opts]) => [id, opts.silent])).toEqual([[12, true], [11, true], [10, true]]);
  });

  it('строка пакета, закрытая вместе со своим родителем, сохраняет его cascadeFrom', async () => {
    await setStatusClosingChildren(11, 'done', VIEWER, { closeChildren: true, cascadeFrom: 10 });
    const calls = mocks.setStatusInTransaction.mock.calls as unknown as Array<[unknown, number, string, number, { cascadeFrom?: number }]>;
    expect(calls.map(([, id, , , opts]) => [id, opts.cascadeFrom])).toEqual([[12, 11], [11, 10]]);
  });

  it('при auto_close_children на доске закрытие подзадач и родителя идёт в одной транзакции и откатывается при отказе перехода родителя (#604)', async () => {
    mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('"targetActive"')) {
        return { rows: [{ typeKey: 'task', currentActive: true, targetActive: false, accountId: 1 }] };
      }
      if (sql.includes('WHERE r.parent_id = $1')) {
        const kids = Number(params[0]) === 10 ? [11] : [];
        return { rows: kids.map((id) => ({ id, title: `#${id}`, typeKey: 'task', statusSetId: 1, visible: true })) };
      }
      if (sql.includes('auto_close_children')) {
        return { rows: [{ autoCloseParent: false, autoCloseChildren: true }] };
      }
      return { rows: [] };
    });
    mocks.setStatusInTransaction.mockImplementation(async (_c: unknown, id: number) => {
      if (id === 10) {
        throw Object.assign(new Error('Переход в этот статус недоступен по процессу'), { status: 400 });
      }
    });

    await expect(setStatusClosingChildren(10, 'done', VIEWER, { closeChildren: false })).rejects.toMatchObject({
      status: 400,
      message: 'Переход в этот статус недоступен по процессу',
    });
    // Одна транзакция на всё: отказ родителя гарантированно откатывает закрытие подзадачи #11.
    expect(mocks.tx).toHaveBeenCalledTimes(1);
    const parentQuery = mocks.query.mock.calls.find(([sql]) => String(sql).includes('WHERE r.parent_id = $1'));
    expect(String(parentQuery?.[0])).toContain('r.account_id = $2');
  });

  it('автозакрытие подзадач отклоняет недоступную или запрещённую к правке подзадачу и не закрывает никого (#604)', async () => {
    // 1) Невидимая подзадача -> 409
    mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('"targetActive"')) {
        return { rows: [{ typeKey: 'task', currentActive: true, targetActive: false, accountId: 1 }] };
      }
      if (sql.includes('WHERE r.parent_id = $1')) {
        const kids = Number(params[0]) === 10 ? [11] : [];
        return { rows: kids.map((id) => ({ id, title: 'Секрет', typeKey: 'task', statusSetId: 1, visible: false })) };
      }
      if (sql.includes('auto_close_children')) {
        return { rows: [{ autoCloseParent: false, autoCloseChildren: true }] };
      }
      return { rows: [] };
    });
    await expect(setStatusClosingChildren(10, 'done', VIEWER, { closeChildren: false })).rejects.toMatchObject({ status: 409 });
    expect(mocks.setStatusInTransaction).not.toHaveBeenCalled();

    // 2) Подзадача с запретом правки (assertMayChangeTask 403) -> 403, никто не закрыт
    mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('"targetActive"')) {
        return { rows: [{ typeKey: 'task', currentActive: true, targetActive: false, accountId: 1 }] };
      }
      if (sql.includes('WHERE r.parent_id = $1')) {
        const kids = Number(params[0]) === 10 ? [11] : [];
        return { rows: kids.map((id) => ({ id, title: 'Чужая', typeKey: 'task', statusSetId: 1, visible: true })) };
      }
      if (sql.includes('auto_close_children')) {
        return { rows: [{ autoCloseParent: false, autoCloseChildren: true }] };
      }
      return { rows: [] };
    });
    mocks.assertMayChangeTask.mockRejectedValueOnce(Object.assign(new Error('нет прав'), { status: 403 }));
    await expect(setStatusClosingChildren(10, 'done', VIEWER, { closeChildren: false })).rejects.toMatchObject({ status: 403 });
    expect(mocks.setStatusInTransaction).not.toHaveBeenCalled();
  });
});
