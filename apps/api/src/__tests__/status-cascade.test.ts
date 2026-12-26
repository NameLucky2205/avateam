import { beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { setStatusInTransaction } from '../records/status.js';

const mocks = vi.hoisted(() => ({ notifyBlocked: vi.fn(), notifyMany: vi.fn(), assertMayChange: vi.fn() }));
vi.mock('../db.js', () => ({}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
vi.mock('../events.js', () => ({ emit: vi.fn() }));
vi.mock('../notifications.js', () => ({ notifyMany: mocks.notifyMany }));
vi.mock('../dev/blocker-notify.js', () => ({ notifyBlockedRecordsOnBlockerClosed: mocks.notifyBlocked }));
vi.mock('../dev/status-follow.js', () => ({ followStatusOnBoards: vi.fn() }));
vi.mock('../dev/severity-sla.js', () => ({ evaluateSlaOutcomeOnClose: () => null }));
vi.mock('../helpdesk/sla.js', () => ({ applyTicketDeadline: vi.fn() }));
vi.mock('../record-recurrence.js', () => ({ parseRecurrence: () => null }));
vi.mock('../user-timezone.js', () => ({}));
vi.mock('../crm/deal-rules.js', () => ({ assertDealRules: vi.fn() }));
vi.mock('../records/scope.js', () => ({ withRecordActor: (_: number, fn: () => unknown) => fn() }));
vi.mock('../records/rights.js', () => ({ assertMayChangeTask: mocks.assertMayChange }));
vi.mock('../records/assignees.js', () => ({ watcherUserIds: async () => [] }));
vi.mock('../records/read.js', () => ({}));

function setup(parentResolution?: string, statusActive = true) {
  const updates = new Map<number, unknown>();
  const history = new Map<number, unknown>();
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    const id = Number(params[0]);
    if (sql.includes('SELECT r.status_id')) return { rows: [{
      status_id: 1, status_active: statusActive, status_key: 'new', type_key: 'task', title: 'Задача ' + id, status_set_id: 7,
      parent_id: id === 11 ? 10 : null, data: id === 10 ? { resolution: parentResolution } : {},
    }] };
    if (sql.includes('SELECT id, key, name, active')) return { rows: [{ id: 2, key: params[1], active: false }] };
    if (sql.includes('UPDATE records')) updates.set(Number(params[1]), JSON.parse(String(params[3] ?? '{}')));
    if (sql.includes("'status_change'")) history.set(id, JSON.parse(String(params[2])));
    if (sql.includes('FROM records ch JOIN records p')) return { rows: [{ id: 10, title: 'Родитель' }] };
    if (sql.includes('FOR UPDATE OF r')) return { rows: [{ typeKey: 'task', statusSetId: 7, statusActive: true }] };
    if (sql.includes('auto_close_parent')) return { rows: [{ autoCloseParent: true }] };
    if (sql.includes('AS "openCount"')) return { rows: [{ openCount: 0, doneCount: 1 }] };
    if (sql.includes('SELECT key, active FROM statuses')) return { rows: [{ key: 'done', active: false }] };
    return { rows: [], rowCount: 0 };
  });
  return { client: { query } as unknown as pg.PoolClient, updates, history };
}

describe('Итог и блокеры при закрытии подзадач (#332, #335)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('закрывает родителя с собственным итогом и уведомляет ровно раз на задачу', async () => {
    const { client, updates, history } = setup();
    await setStatusInTransaction(client, 11, 'done', 5, { resolution: 'duplicate' });
    expect(updates.get(11)).toMatchObject({ resolution: 'duplicate' });
    expect(updates.get(10)).toMatchObject({ resolution: 'done' });
    expect(history.get(10)).toMatchObject({ resolution: 'done' });
    expect(mocks.notifyBlocked.mock.calls.map(([, , record, actor]) => [record.id, actor])).toEqual([[11, 5], [10, 5]]);
    expect(mocks.assertMayChange.mock.calls).toEqual([[11, 5]]);
  });

  it('сохраняет итог родителя и тихий режим до конца каскада', async () => {
    const { client, updates } = setup('cannot_reproduce');
    await setStatusInTransaction(client, 11, 'done', 5, { silent: true });
    expect(updates.get(10)).toMatchObject({ resolution: 'cannot_reproduce' });
    expect(mocks.notifyBlocked).not.toHaveBeenCalled();
    expect(mocks.notifyMany).not.toHaveBeenCalled();
  });

  it('закрытие вместе с родителем ставит итог отмены и не запускает обратный каскад', async () => {
    const { client, updates } = setup();
    await setStatusInTransaction(client, 11, 'cancelled', 5, { cascadeFrom: 10 });
    expect([...updates]).toEqual([[11, { resolution: 'wont_do' }]]);
    expect(mocks.notifyBlocked).toHaveBeenCalledTimes(1);
  });

  it('переход между конечными статусами не уведомляет о повторном снятии блокера', async () => {
    const { client } = setup(undefined, false);
    await setStatusInTransaction(client, 10, 'cancelled', 5);
    expect(mocks.notifyBlocked).not.toHaveBeenCalled();
  });

  it('обычный служебный переход остаётся без автоматического итога и уведомлений о блокерах', async () => {
    const { client, updates } = setup();
    await setStatusInTransaction(client, 11, 'done', 5, { system: true });
    expect(updates.get(11)).toEqual({});
    expect(updates.get(10)).toEqual({});
    expect(mocks.notifyBlocked).not.toHaveBeenCalled();
  });
});
