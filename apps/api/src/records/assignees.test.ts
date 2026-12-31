import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eventMatches } from '../webhooks/model.js';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  emit: vi.fn(async () => 1),
  notify: vi.fn(async () => undefined),
  assertAssignableUsers: vi.fn(async () => undefined),
  assertMayChangeTask: vi.fn(async () => undefined),
  recordActorFacts: vi.fn(),
  withRecordActor: vi.fn((_actorId: number | null | undefined, fn: () => unknown) => fn()),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: (fn: (c: { query: typeof mocks.txQuery }) => Promise<unknown>) => fn({ query: mocks.txQuery }),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../events.js', () => ({ emit: mocks.emit }));
vi.mock('../notifications.js', () => ({ notify: mocks.notify }));
vi.mock('../assignee-validation.js', () => ({ assertAssignableUsers: mocks.assertAssignableUsers }));
vi.mock('./rights.js', () => ({
  assertMayChangeTask: mocks.assertMayChangeTask,
  recordActorFacts: mocks.recordActorFacts,
  throwUnless: vi.fn(),
}));
vi.mock('./scope.js', () => ({ withRecordActor: mocks.withRecordActor }));

import { addAssignee, removeAssignee, transferTaskAssignee } from './assignees.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordActorFacts.mockResolvedValue({
    typeKey: 'task',
    isDev: false,
    actor: { userId: 1, role: 'admin', isAuthor: true },
  });
});

describe('#752 assignees emit record.assignee_changed domain events', () => {
  it('addAssignee emits record.assignee_changed inside transaction and matches webhook subscriptions', async () => {
    mocks.poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT r.title, ot.key')) return { rows: [{ title: 'Задача 10', typeKey: 'task' }], rowCount: 1 };
      if (sql.includes('SELECT role FROM record_assignees')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM record_assignees ra JOIN users u')) return { rows: [{ id: 55, name: 'Анна', role: 'assignee' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO record_assignees')) return { rows: [], rowCount: 1 };
      if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Анна' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });

    await addAssignee(10, 55, 'assignee', 1);

    expect(mocks.emit).toHaveBeenCalledTimes(1);
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({ query: mocks.txQuery }),
      {
        accountId: 1,
        aggregateType: 'record',
        aggregateId: 10,
        type: 'record.assignee_changed',
        payload: { recordId: 10, action: 'added', userId: 55, role: 'assignee' },
        actorId: 1,
      },
    );
    expect(eventMatches('record.assignee_changed', 'record.assignee_changed')).toBe(true);
    expect(eventMatches('record.*', 'record.assignee_changed')).toBe(true);
    expect(eventMatches('*', 'record.assignee_changed')).toBe(true);
  });

  it('addAssignee does not emit when user already holds the role', async () => {
    mocks.poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT r.title, ot.key')) return { rows: [{ title: 'Задача 10', typeKey: 'task' }], rowCount: 1 };
      if (sql.includes('SELECT role FROM record_assignees')) return { rows: [{ role: 'assignee' }], rowCount: 1 };
      if (sql.includes('FROM record_assignees ra JOIN users u')) return { rows: [{ id: 55, name: 'Анна', role: 'assignee' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });

    await addAssignee(10, 55, 'assignee', 1);

    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('removeAssignee emits record.assignee_changed when a member is removed', async () => {
    mocks.poolQuery.mockResolvedValue({ rows: [], rowCount: 0 });
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE OF r')) return { rows: [{ typeKey: 'task', authorId: 1 }], rowCount: 1 };
      if (sql.includes('SELECT ra.user_id')) return { rows: [{ userId: 55, role: 'assignee', status: 'active' }, { userId: 56, role: 'assignee', status: 'active' }], rowCount: 2 };
      if (sql.includes('DELETE FROM record_assignees')) return { rows: [{ role: 'assignee' }], rowCount: 1 };
      if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Анна' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });

    await removeAssignee(10, 55, 'assignee', 1);

    expect(mocks.emit).toHaveBeenCalledTimes(1);
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({ query: mocks.txQuery }),
      {
        accountId: 1,
        aggregateType: 'record',
        aggregateId: 10,
        type: 'record.assignee_changed',
        payload: { recordId: 10, action: 'removed', userId: 55, role: 'assignee' },
        actorId: 1,
      },
    );
  });

  it('removeAssignee does not emit when nothing was deleted', async () => {
    mocks.poolQuery.mockResolvedValue({ rows: [], rowCount: 0 });
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE OF r')) return { rows: [{ typeKey: 'task', authorId: 1 }], rowCount: 1 };
      if (sql.includes('SELECT ra.user_id')) return { rows: [], rowCount: 0 };
      if (sql.includes('DELETE FROM record_assignees')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    });

    await removeAssignee(10, 55, 'assignee', 1);

    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('transferTaskAssignee emits record.assignee_changed for both added and removed assignees', async () => {
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("ot.key='task'")) return { rows: [{ title: 'Задача 10' }], rowCount: 1 };
      if (sql.includes('ORDER BY user_id FOR UPDATE')) return { rows: [{ userId: 55, role: 'assignee' }], rowCount: 1 };
      if (sql.includes('SELECT ra.user_id')) return { rows: [{ userId: 55, role: 'assignee', status: 'active' }], rowCount: 1 };
      if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Сотрудник' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });

    const ids = await transferTaskAssignee(10, 55, 56, 1);

    expect(ids).toEqual([56]);
    expect(mocks.emit).toHaveBeenCalledTimes(2);
    expect(mocks.emit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ query: mocks.txQuery }),
      {
        accountId: 1,
        aggregateType: 'record',
        aggregateId: 10,
        type: 'record.assignee_changed',
        payload: { recordId: 10, action: 'added', userId: 56, role: 'assignee' },
        actorId: 1,
      },
    );
    expect(mocks.emit).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ query: mocks.txQuery }),
      {
        accountId: 1,
        aggregateType: 'record',
        aggregateId: 10,
        type: 'record.assignee_changed',
        payload: { recordId: 10, action: 'removed', userId: 55, role: 'assignee' },
        actorId: 1,
      },
    );
  });
});

describe('#656 removeAssignee without role logs actual removed roles', () => {
  it('logs "снят участник" and emits participant role when removing a participant without role param', async () => {
    mocks.poolQuery.mockResolvedValue({ rows: [], rowCount: 0 });
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE OF r')) return { rows: [{ typeKey: 'project', authorId: 1 }], rowCount: 1 };
      if (sql.includes('SELECT ra.user_id')) return { rows: [{ userId: 55, role: 'participant', status: 'active' }], rowCount: 1 };
      if (sql.includes('DELETE FROM record_assignees')) return { rows: [{ role: 'participant' }], rowCount: 1 };
      if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Анна' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });

    await removeAssignee(10, 55, undefined, 1);

    const actionInsert = mocks.txQuery.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes('INSERT INTO record_actions'));
    expect(actionInsert).toBeDefined();
    expect(actionInsert?.[1]?.[2]).toBe('снят участник: Анна');
    expect(JSON.parse(String(actionInsert?.[1]?.[3]))).toEqual({
      kind: 'assignee', action: 'removed', userId: 55, role: 'participant',
    });
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({ query: mocks.txQuery }),
      expect.objectContaining({
        type: 'record.assignee_changed',
        payload: { recordId: 10, action: 'removed', userId: 55, role: 'participant' },
      }),
    );
  });

  it('logs "снят наблюдатель" and emits auditor role when removing a watcher without role param', async () => {
    mocks.poolQuery.mockResolvedValue({ rows: [], rowCount: 0 });
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE OF r')) return { rows: [{ typeKey: 'project', authorId: 1 }], rowCount: 1 };
      if (sql.includes('SELECT ra.user_id')) return { rows: [{ userId: 55, role: 'auditor', status: 'active' }], rowCount: 1 };
      if (sql.includes('DELETE FROM record_assignees')) return { rows: [{ role: 'auditor' }], rowCount: 1 };
      if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Иван' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });

    await removeAssignee(10, 55, undefined, 1);

    const actionInsert = mocks.txQuery.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes('INSERT INTO record_actions'));
    expect(actionInsert?.[1]?.[2]).toBe('снят наблюдатель: Иван');
    expect(JSON.parse(String(actionInsert?.[1]?.[3]))).toEqual({
      kind: 'assignee', action: 'removed', userId: 55, role: 'auditor',
    });
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({ query: mocks.txQuery }),
      expect.objectContaining({
        payload: { recordId: 10, action: 'removed', userId: 55, role: 'auditor' },
      }),
    );
  });

  it('logs and emits every removed role separately when a user held multiple roles', async () => {
    mocks.poolQuery.mockResolvedValue({ rows: [], rowCount: 0 });
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE OF r')) return { rows: [{ typeKey: 'project', authorId: 1 }], rowCount: 1 };
      if (sql.includes('SELECT ra.user_id')) {
        return {
          rows: [
            { userId: 55, role: 'assignee', status: 'active' },
            { userId: 55, role: 'participant', status: 'active' },
            { userId: 56, role: 'assignee', status: 'active' },
          ],
          rowCount: 3,
        };
      }
      if (sql.includes('DELETE FROM record_assignees')) {
        return { rows: [{ role: 'assignee' }, { role: 'participant' }], rowCount: 2 };
      }
      if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Анна' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });

    await removeAssignee(10, 55, undefined, 1);

    const actionInserts = mocks.txQuery.mock.calls.filter(([sql]) => typeof sql === 'string' && sql.includes('INSERT INTO record_actions'));
    expect(actionInserts).toHaveLength(2);
    expect(actionInserts.map((c) => c[1]?.[2])).toEqual(['снят исполнитель: Анна', 'снят участник: Анна']);
    expect(mocks.emit).toHaveBeenCalledTimes(2);
    expect(mocks.emit).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({
      payload: { recordId: 10, action: 'removed', userId: 55, role: 'assignee' },
    }));
    expect(mocks.emit).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({
      payload: { recordId: 10, action: 'removed', userId: 55, role: 'participant' },
    }));
  });
});
