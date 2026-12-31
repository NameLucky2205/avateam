// Unit-тесты без PostgreSQL для прав на связи (#513) и возвращаемого списка при удалении (#749).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from './records.js';

const mocks = vi.hoisted(() => {
  const clientQuery = vi.fn();
  const poolQuery = vi.fn();
  const tx = vi.fn(async <T>(fn: (c: { query: typeof clientQuery }) => Promise<T>) => fn({ query: clientQuery }));
  const recordVisibleTo = vi.fn();
  const isRecordAuditor = vi.fn();
  const assertMayChangeTask = vi.fn();
  const can = vi.fn();
  const assertMayHandleTicket = vi.fn();
  const getRecord = vi.fn();
  const updateRecordWithoutResult = vi.fn();
  return {
    clientQuery,
    poolQuery,
    tx,
    recordVisibleTo,
    isRecordAuditor,
    assertMayChangeTask,
    can,
    assertMayHandleTicket,
    getRecord,
    updateRecordWithoutResult,
  };
});

vi.mock('./db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: mocks.tx,
}));
vi.mock('./records.js', () => ({
  recordVisibleTo: mocks.recordVisibleTo,
  isRecordAuditor: mocks.isRecordAuditor,
  assertMayChangeTask: mocks.assertMayChangeTask,
  getRecord: mocks.getRecord,
  updateRecordWithoutResult: mocks.updateRecordWithoutResult,
}));
vi.mock('./permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./permissions.js')>();
  return { ...actual, can: mocks.can };
});
vi.mock('./helpdesk/rights.js', () => ({
  assertMayHandleTicket: mocks.assertMayHandleTicket,
}));

const { addLink, deleteLink } = await import('./links.js');
const { assertLinkEndpointEditable } = await import('./mcp/link-tools.js');

const MEMBER: Viewer = { userId: 12, role: 'member', isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.poolQuery.mockReset();
  mocks.clientQuery.mockReset();
  mocks.recordVisibleTo.mockReset().mockResolvedValue(true);
  mocks.isRecordAuditor.mockReset().mockResolvedValue(false);
  mocks.assertMayChangeTask.mockReset().mockResolvedValue(undefined);
  mocks.can.mockReset().mockResolvedValue(true);
  mocks.assertMayHandleTicket.mockReset().mockResolvedValue(undefined);
});

describe('права редактирования на addLink и deleteLink (#513)', () => {
  it('addLink отклоняет 403 при отсутствии can(typeKey, role, "edit") на исходной или целевой записи', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{ id: 10, key: 'deal' }, { id: 20, key: 'contract' }],
    });
    mocks.can.mockImplementation(async (typeKey: string) => typeKey !== 'contract');

    await expect(addLink(10, 20, 'rel', MEMBER)).rejects.toMatchObject({ status: 403 });
    expect(mocks.can).toHaveBeenCalledWith('deal', 'member', 'edit');
    expect(mocks.can).toHaveBeenCalledWith('contract', 'member', 'edit');
    expect(mocks.poolQuery).toHaveBeenCalledTimes(1); // INSERT не выполнялся
  });

  it('addLink отклоняет 403, если assertMayChangeTask запрещает менять чужую задачу (любую из сторон)', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{ id: 10, key: 'task' }, { id: 20, key: 'task' }],
    });
    mocks.assertMayChangeTask.mockImplementation(async (id: number) => {
      if (id === 20) throw Object.assign(new Error('Менять задачу могут только её постановщик, исполнитель или администратор'), { status: 403 });
    });

    await expect(addLink(10, 20, 'blocks', MEMBER)).rejects.toMatchObject({ status: 403 });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('addLink отклоняет 403, если assertMayHandleTicket запрещает менять чужое обращение', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{ id: 10, key: 'ticket' }, { id: 20, key: 'task' }],
    });
    mocks.assertMayHandleTicket.mockRejectedValueOnce(
      Object.assign(new Error('Обращение ведёт Оператор 7'), { status: 403 }),
    );

    await expect(addLink(10, 20, 'rel', MEMBER)).rejects.toMatchObject({ status: 403 });
    expect(mocks.assertMayHandleTicket).toHaveBeenCalledWith(10, { userId: 12, role: 'member' });
    expect(mocks.poolQuery).toHaveBeenCalledTimes(1);
  });

  it('addLink возвращает 404 до проверок 403, если вторая запись невидима', async () => {
    mocks.recordVisibleTo.mockImplementation(async (id: number) => id === 10);

    await expect(addLink(10, 20, 'rel', MEMBER)).rejects.toMatchObject({ status: 404 });
    expect(mocks.can).not.toHaveBeenCalled();
    expect(mocks.assertMayChangeTask).not.toHaveBeenCalled();
    expect(mocks.assertMayHandleTicket).not.toHaveBeenCalled();
  });

  it('deleteLink проверяет can(..., "edit"), assertMayChangeTask и assertMayHandleTicket до DELETE', async () => {
    // 1) нет права edit на тип
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ fromId: 10, toId: 20 }] })
      .mockResolvedValueOnce({ rows: [{ id: 10, key: 'deal' }, { id: 20, key: 'deal' }] });
    mocks.can.mockResolvedValueOnce(false);
    await expect(deleteLink(5, MEMBER)).rejects.toMatchObject({ status: 403 });
    expect(mocks.poolQuery.mock.calls.some(([sql]) => String(sql).includes('DELETE FROM record_links'))).toBe(false);

    // 2) нет права менять чужую задачу
    mocks.poolQuery.mockReset();
    mocks.can.mockResolvedValue(true);
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ fromId: 10, toId: 20 }] })
      .mockResolvedValueOnce({ rows: [{ id: 10, key: 'task' }, { id: 20, key: 'task' }] });
    mocks.assertMayChangeTask.mockRejectedValueOnce(Object.assign(new Error('чужая задача'), { status: 403 }));
    await expect(deleteLink(5, MEMBER)).rejects.toMatchObject({ status: 403 });
    expect(mocks.poolQuery.mock.calls.some(([sql]) => String(sql).includes('DELETE FROM record_links'))).toBe(false);

    // 3) нет права вести обращение
    mocks.poolQuery.mockReset();
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ fromId: 10, toId: 20 }] })
      .mockResolvedValueOnce({ rows: [{ id: 10, key: 'ticket' }, { id: 20, key: 'task' }] });
    mocks.assertMayHandleTicket.mockRejectedValueOnce(Object.assign(new Error('чужое обращение'), { status: 403 }));
    await expect(deleteLink(5, MEMBER)).rejects.toMatchObject({ status: 403 });
    expect(mocks.poolQuery.mock.calls.some(([sql]) => String(sql).includes('DELETE FROM record_links'))).toBe(false);
  });

  it('MCP assertLinkEndpointEditable также проверяет assertMayChangeTask и assertMayHandleTicket (#513)', async () => {
    mocks.getRecord.mockResolvedValue({ id: 10, objectTypeKey: 'task' });
    mocks.assertMayChangeTask.mockRejectedValueOnce(Object.assign(new Error('чужая задача'), { status: 403 }));
    await expect(assertLinkEndpointEditable(10, 'Задача', MEMBER)).rejects.toMatchObject({ status: 403 });

    mocks.getRecord.mockResolvedValue({ id: 11, objectTypeKey: 'ticket' });
    mocks.assertMayChangeTask.mockResolvedValueOnce(undefined);
    mocks.assertMayHandleTicket.mockRejectedValueOnce(Object.assign(new Error('чужое обращение'), { status: 403 }));
    await expect(assertLinkEndpointEditable(11, 'Обращение', MEMBER)).rejects.toMatchObject({ status: 403 });
  });

  it('отклоняет внешнего не-сотрудника (isStaff: false) с 403 и даёт единый 404 «Связь не найдена» в deleteLink на скрытой записи', async () => {
    const external: Viewer = { userId: 99, role: 'member', isStaff: false };
    await expect(addLink(10, 20, 'rel', external)).rejects.toMatchObject({ status: 403 });
    await expect(assertLinkEndpointEditable(10, 'Обращение', external)).rejects.toMatchObject({ status: 403 });

    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ fromId: 10, toId: 20 }] });
    mocks.recordVisibleTo.mockImplementation(async (id: number) => id === 10);
    await expect(deleteLink(5, MEMBER)).rejects.toMatchObject({ status: 404, message: 'Связь не найдена' });
  });
});

describe('deleteLink возвращает связи текущей открытой записи (#749)', () => {
  it('при переданном forRecordId === toId возвращает listLinks(toId), а не listLinks(fromId)', async () => {
    const linkBD = { id: 9, fromId: 20, toId: 40, kind: 'rel', otherId: 40, dir: 'out' };
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ fromId: '10', toId: '20' }] }) // SELECT link A(10) -> B(20)
      .mockResolvedValueOnce({ rows: [{ id: 10, key: 'task' }, { id: 20, key: 'task' }] }) // types
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // DELETE
      .mockResolvedValueOnce({ rows: [linkBD] }) // listLinks(20) explicit
      .mockResolvedValueOnce({ rows: [] }); // listLinks(20) derived

    const links = await deleteLink(5, MEMBER, 20);
    expect(links).toEqual([linkBD]);
    // Проверяем, что listLinks вызван именно для recordId=20 (цель), а не 10 (источник)
    expect(mocks.poolQuery.mock.calls[3]?.[1]?.[0]).toBe(20);
    expect(mocks.poolQuery.mock.calls[4]?.[1]?.[0]).toBe(20);
  });

  it('без forRecordId или при постороннем forRecordId возвращает связи источника fromId', async () => {
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ fromId: 10, toId: 20 }] })
      .mockResolvedValueOnce({ rows: [{ id: 10, key: 'task' }, { id: 20, key: 'task' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await deleteLink(5, MEMBER, 999);
    expect(mocks.poolQuery.mock.calls[3]?.[1]?.[0]).toBe(10);
  });
});
