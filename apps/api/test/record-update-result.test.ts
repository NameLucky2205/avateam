import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordUpdate } from '@avateam/shared';
import type { Role } from '../src/auth/sessions.js';

const db = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn(), inTransaction: false }));
vi.mock('../src/db.js', () => ({
  pool: { query: db.query },
  currentAccountId: () => 7,
  runWithAccount: (_id: number, fn: () => unknown) => fn(),
  tx: async (fn: (client: { query: typeof db.query }) => unknown) => {
    db.transaction();
    db.inTransaction = true;
    try { return await fn({ query: db.query }); } finally { db.inTransaction = false; }
  },
}));
vi.mock('../src/metamodel.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/metamodel.js')>(),
  accountId: async () => 7,
}));

import { updateRecord, updateRecordWithoutResult } from '../src/records.js';

type Action = { id: number; type: string; payload: unknown };
const fixture = {
  role: 'member' as Role,
  recordRoles: [] as string[],
  typeKey: 'document',
  visible: true,
  customRole: false,
  title: 'Before',
  dueAt: '2026-11-12T10:00:00.000Z' as string | null,
  writeFailure: undefined as Error | undefined,
  events: [] as unknown[][],
  outbox: [] as unknown[][],
  actions: [] as Action[],
};

function resetFixture(role: Role = 'member'): void {
  Object.assign(fixture, {
    role, recordRoles: [], typeKey: 'document', visible: true, customRole: false,
    title: 'Before', dueAt: '2026-11-12T10:00:00.000Z', writeFailure: undefined,
    events: [], outbox: [], actions: [],
  });
  db.query.mockClear();
  db.transaction.mockClear();
}

beforeEach(() => {
  resetFixture();
  // Only the database transport and account lookup are stubbed. Real mutation,
  // permission context, event/outbox, card hydration and redaction code execute.
  // Reject unknown SQL so extra reads cannot silently pass this regression test.
  db.query.mockImplementation(async (rawSql: string, params: unknown[] = []) => {
    const sql = rawSql.replace(/\s+/g, ' ').trim();
    const rows = (values: unknown[]) => ({ rows: values, rowCount: values.length });
    if (sql.includes('u.permission_role_id AS "roleId"')) {
      return rows([{ roleId: fixture.customRole ? 9 : null, active: true, status: 'active' }]);
    }
    if (sql.includes('FROM permission_role_rules')) {
      return rows([{ objectTypeId: 10, canView: true, canCreate: false, canEdit: false, canDelete: false, rowScope: 'all' }]);
    }
    if (sql.includes('AS "accountRole"')) {
      return rows([{ typeKey: fixture.typeKey, objectTypeId: 10, data: {}, authorId: 41,
        roles: fixture.recordRoles, accountRole: fixture.role }]);
    }
    if (sql.startsWith('SELECT role, is_staff AS "isStaff"')) return rows([{ role: fixture.role, isStaff: true }]);
    if (sql.startsWith('SELECT r.id, r.object_type_id AS "objectTypeId"')) return rows([{ id: 31, objectTypeId: 10 }]);
    if (sql.startsWith('SELECT 1 FROM records r WHERE r.id=$1')) return rows(fixture.visible ? [{ '?column?': 1 }] : []);
    if (sql.includes('FROM object_permissions WHERE object_type_id=$1')) return rows([]);
    if (sql.includes('AS "assigneeCount"')) {
      return rows([{ typeKey: fixture.typeKey, dueAt: fixture.dueAt, data: {}, authorId: 41, assigneeCount: 1 }]);
    }
    if (sql.includes('AS "oldTitle"')) {
      expect(db.inTransaction).toBe(true);
      return rows([{ objectTypeKey: fixture.typeKey, data: fixture.typeKey === 'task' ? { priority: 2 } : {}, oldTitle: fixture.title,
        oldDueAt: fixture.dueAt, oldStartAt: null, oldProjectId: null,
        oldTeamId: null, oldAuthorId: 41, oldParentId: null }]);
    }
    if (sql.startsWith('SELECT id, key, name, base, status_set_id FROM object_types WHERE')) {
      return rows([{ id: 10, key: fixture.typeKey, name: 'Задача' }]);
    }
    if (sql.includes('FROM fields WHERE object_type_id=$1 ORDER BY position, id')) {
      return rows([{ id: 15, key: 'priority', name: 'Приоритет', type: 'number', options: {} }]);
    }
    if (sql.startsWith('UPDATE records SET data=$1, updated_at=now() WHERE id=$2')) {
      expect(db.inTransaction).toBe(true);
      return rows([{ id: 31 }]);
    }
    if (sql.startsWith('UPDATE records SET title=$1, updated_at=now() WHERE id=$2')) {
      expect(db.inTransaction).toBe(true);
      if (fixture.writeFailure) throw fixture.writeFailure;
      expect(params).toEqual(['After', 31]);
      fixture.title = String(params[0]);
      return rows([{ id: 31 }]);
    }
    if (sql.startsWith('INSERT INTO domain_events')) {
      expect(db.inTransaction).toBe(true);
      fixture.events.push([...params]);
      return rows([{ id: fixture.events.length }]);
    }
    if (sql.startsWith('INSERT INTO outbox')) {
      expect(db.inTransaction).toBe(true);
      fixture.outbox.push([...params]);
      return rows([]);
    }
    if (sql.startsWith('INSERT INTO record_actions')) {
      expect(db.inTransaction).toBe(true);
      fixture.actions.push({ id: 11, type: 'field_change', payload: JSON.parse(String(params[2])) });
      return rows([]);
    }
    if (sql.startsWith('SELECT r.id,')) {
      expect(db.inTransaction).toBe(false);
      return rows([{ id: 31, objectTypeId: 10, objectTypeKey: fixture.typeKey,
        title: fixture.title, data: { public: 'Visible', secret: 'Hidden' } }]);
    }
    if (sql.includes('FROM record_assignees ra JOIN users u')) return rows([]);
    if (sql.includes('FROM record_locations l')) return rows([]);
    if (sql.startsWith('SELECT count(*)::int AS n, min(id) AS minid FROM record_actions')) {
      // One older hidden-field change already exists before this mutation.
      return rows([{ n: fixture.actions.length + 1, minid: 10 }]);
    }
    if (sql.includes('FROM record_actions') && sql.includes('ORDER BY id DESC LIMIT $2')) {
      return rows([...fixture.actions, { id: 10, type: 'field_change', payload: {
        changes: [{ key: 'secret', old: 'Old secret', new: 'Hidden' }],
      } }]);
    }
    if (sql.includes('FROM record_actions') && sql.includes('is_pinned=true')) return rows([]);
    if (sql === 'SELECT role FROM users WHERE id=$1') return rows([{ role: fixture.role }]);
    if (sql.includes('FROM field_permissions WHERE object_type_id=$1 AND role=$2')) {
      return rows([{ fieldKey: 'secret', canView: false, canEdit: false }]);
    }
    // Закрытых проектов и проектов-допусков в сценарии нет: видимость по
    // проектам (!74, после этой ветки) здесь ничего не отсекает.
    if (sql.startsWith('SELECT project_acl.project_id FROM project_access project_acl')) return rows([]);
    if (sql.startsWith('WITH RECURSIVE member_record_ancestors')) return rows([]);
    throw new Error(`Unexpected SQL: ${sql}`);
  });
});

const calls = () => db.query.mock.calls.map(([sql, params]) => ({ sql: String(sql).replace(/\s+/g, ' ').trim(), params }));
const effects = () => ({ title: fixture.title, events: fixture.events, outbox: fixture.outbox, actions: fixture.actions });
const patch: RecordUpdate = { title: 'After' };

describe('record update without a discarded card', () => {
  it.each([
    { priority: 2, actualChanged: [] },
    { priority: 1, actualChanged: ['priority'] },
  ])('reports only effective changes to project rules for priority 2 → $priority', async ({ priority, actualChanged }) => {
    resetFixture('admin');
    fixture.typeKey = 'task';
    await updateRecordWithoutResult(31, { data: { priority } }, 41);
    const changed = fixture.events.find(params => params[3] === 'record.field_changed');
    expect(JSON.parse(String(changed?.[4]))).toEqual({ recordId: 31, changed: ['priority'], actualChanged });
    expect(fixture.actions).toHaveLength(actualChanged.length);
  });

  it.each(['owner', 'admin', 'member'] as const)('%s: preserves writes and removes only the post-mutation readback', async role => {
    resetFixture(role);
    const card = await updateRecord(31, patch, 41);
    const returningCalls = calls();
    const returningEffects = effects();
    expect(card.title).toBe('After');
    expect(card.data).toEqual(role === 'member' ? { public: 'Visible' } : { public: 'Visible', secret: 'Hidden' });
    expect(card.actions).toHaveLength(role === 'member' ? 1 : 2);
    expect(card.actions.some((action: Action) => JSON.stringify(action).includes('Old secret'))).toBe(role !== 'member');

    resetFixture(role);
    expect(await updateRecordWithoutResult(31, patch, 41)).toBeUndefined();
    const commandCalls = calls();
    expect(effects()).toEqual(returningEffects);
    expect(fixture.events).toEqual([[7, 'record', 31, 'record.updated', JSON.stringify({ changed: [] }), 41]]);
    expect(fixture.outbox).toEqual([[1]]);
    expect(fixture.actions).toEqual([{ id: 11, type: 'field_change', payload: {
      changes: [{ key: 'title', label: 'Название', old: 'Before', new: 'After' }],
    } }]);
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(commandCalls).toEqual(returningCalls.slice(0, commandCalls.length));
    // This fixture includes a nonempty feed (and therefore the pinned query).
    // Quantify the reads actually avoided here, without a timing assertion.
    const discardedReads = returningCalls.slice(commandCalls.length);
    expect(discardedReads).toHaveLength(role === 'member' ? 8 : 7);
    expect(discardedReads.every(({ sql }) => sql.startsWith('SELECT '))).toBe(true);
    expect(discardedReads[0]!.sql).toContain('r.object_type_id');
    expect(discardedReads.some(({ sql }) => sql.includes('FROM record_locations l'))).toBe(true);
    expect(discardedReads.filter(({ sql }) => !sql.startsWith('SELECT r.id,') && sql.includes('FROM record_actions'))).toHaveLength(3);
    expect(commandCalls.some(({ sql }) => sql === 'SELECT role FROM users WHERE id=$1')).toBe(false);
    expect(commandCalls.some(({ sql }) => sql.includes('FROM field_permissions'))).toBe(false);
  });

  it.each([updateRecord, updateRecordWithoutResult])('%s rejects observers before writing', async update => {
    fixture.recordRoles = ['auditor'];
    await expect(update(31, patch, 41)).rejects.toMatchObject({ status: 403,
      message: 'Роль «наблюдатель» на этой записи — доступно только чтение' });
    expect(db.transaction).not.toHaveBeenCalled();
    expect(fixture.title).toBe('Before');
    expect(fixture.events).toEqual([]);
  });

  it.each([updateRecord, updateRecordWithoutResult])('%s preserves hidden-record and custom-role denial', async update => {
    fixture.visible = false;
    await expect(update(31, patch, 41)).rejects.toMatchObject({ status: 404 });
    fixture.visible = true;
    fixture.customRole = true;
    await expect(update(31, patch, 41)).rejects.toMatchObject({ status: 403,
      message: 'Редактирование записей этого типа запрещено' });
    expect(db.transaction).not.toHaveBeenCalled();
    expect(fixture.events).toEqual([]);
  });

  it.each([updateRecord, updateRecordWithoutResult])('%s keeps task validation and database errors', async update => {
    fixture.typeKey = 'task';
    fixture.dueAt = null;
    await expect(update(31, patch, 41)).rejects.toMatchObject({ status: 400,
      message: 'У задачи должен быть срок — укажите его при сохранении' });
    expect(db.transaction).not.toHaveBeenCalled();
    fixture.typeKey = 'document';
    fixture.writeFailure = new Error('database unavailable');
    await expect(update(31, patch, 41)).rejects.toBe(fixture.writeFailure);
    expect(fixture.title).toBe('Before');
    expect(fixture.events).toEqual([]);
    expect(fixture.actions).toEqual([]);
  });
});
