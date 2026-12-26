import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db.js';
import {
  assertProjectAccess, assertProjectScopeChange, assertRecordPrivacyChange, canAccessProject, createProjectVisibility,
  getProjectVisibility, hasRestrictedProjectScope, hiddenProjectRecordIds, normalizeProjectVisibility,
  projectForRecordClone, projectMemberScopeSql, projectRecordScopeSql, projectVisibilitySql, saveProjectVisibility,
} from './project-access.js';
import { recordCreateSchema, recordUpdateSchema } from '@avateam/shared';
import { getRecord, listTrash, recordReadScopeSql, updateRecord, type Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({ query: vi.fn(), emit: vi.fn(), accountId: vi.fn() }));
vi.mock('../db.js', () => ({ currentAccountId: () => 7, pool: { query: mocks.query }, tx: (fn: (db: unknown) => unknown) => fn({ query: mocks.query }) }));
vi.mock('../events.js', () => ({ emit: mocks.emit }));
vi.mock('../permission-context.js', async original => ({ ...await original<object>(), runWithActorPermissions: (_id: number, fn: () => unknown) => fn() }));
vi.mock('../metamodel.js', async original => ({ ...await original<object>(), accountId: mocks.accountId }));

const creator: Viewer = { userId: 11, role: 'member', isStaff: true };
const recipient: Viewer = { userId: 22, role: 'member', isStaff: true };
const acl = (override: object = {}) => ({ authorId: 11, ownerId: 11, mode: 'private', hasAcl: true, userIds: [], ...override });
const db = { query: mocks.query } as Db;
const rows = (value: unknown[]) => ({ rows: value, rowCount: value.length });

beforeEach(() => {
  mocks.query.mockReset();
  mocks.emit.mockReset();
  mocks.accountId.mockResolvedValue(7);
  mocks.query.mockResolvedValue(rows([]));
});

it.each(['owner', 'admin', 'member'] as const)('keeps trash ACL SQL valid for %s', async role => {
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.startsWith('SELECT project_acl.project_id')) return rows([{ project_id: 200 }]);
    if (sql.startsWith('WITH RECURSIVE denied_project_context')) return rows([{ id: 200 }]);
    return rows([]);
  });
  await listTrash({ ...creator, role }, { limit: 900, before: { at: '2026-03-20T14:01:00.001567Z', id: 75 } });
  const [sql, params] = mocks.query.mock.calls.find(([query]) => String(query).includes('r.deleted_at IS NOT NULL'))! as [string, unknown[]];
  expect(sql).toContain('r.deleted_at IS NOT NULL AND');
  expect(sql).toContain('ORDER BY r.deleted_at DESC, r.id DESC LIMIT');
  expect(sql).toContain('a.record_id=page.id');
  expect(sql).toContain('u.account_id=$1');
  expect(sql).toContain('NOT a.is_deleted AND NOT a.is_hidden');
  expect(sql).toContain('a.created_at=page."deletedAt"');
  expect(sql).toContain("NOT (a.payload ? 'mergedFrom')");
  expect(sql).toContain('(r.deleted_at, r.id) <');
  expect(params.slice(-3)).toEqual(['2026-03-20T14:01:00.001567Z', 75, 500]);
  expect(sql).not.toContain('NULLAND');
  // Закрытые проекты — готовым списком в записи и четырёх подписях, без обхода в самом запросе.
  expect(sql).not.toContain('WITH RECURSIVE');
  expect(sql.match(/NOT \(r.id = ANY\(/g)).toHaveLength(5);
  expect(params.filter((value) => Array.isArray(value) && value[0] === 200)).toHaveLength(5);
});

it('masks the title of a private counterparty on an otherwise visible record', async () => {
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.startsWith('SELECT project_acl.project_id')) return rows([{ project_id: 200 }]);
    if (sql.startsWith('WITH RECURSIVE denied_project_context')) return rows([{ id: 200 }]);
    if (sql.includes('AS ids') && sql.includes('FROM records r WHERE r.id=$1')) return rows([{ ids: [101, 300, null, null, null] }]);
    return rows([]);
  });
  await getRecord(101, recipient);
  const [sql, params] = mocks.query.mock.calls.find(([query]) => String(query).includes('cp.title AS "counterpartyName"'))!;
  expect(sql).toContain('LEFT JOIN records cp ON cp.id = r.counterparty_id AND');
  expect(sql).toContain('EXISTS (SELECT 1 FROM records r WHERE r.id=cp.id AND r.deleted_at IS NULL');
  expect(String(sql).match(/NOT \(r.id = ANY\(/g)).toHaveLength(4);
  expect(params[0]).toBe(101);
  expect(params.filter((value: unknown) => Array.isArray(value))).toEqual([[200], [200], [200], [200]]);
  expect(mocks.query.mock.calls.filter(([query]) => String(query).startsWith('WITH RECURSIVE denied_project_context'))).toHaveLength(1);
});

it('checks member project access for the card by walking up from its records, not over every permitted project', async () => {
  mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.includes('AS ids') && sql.includes('FROM records r WHERE r.id=$1')) return rows([{ ids: [101, 300, null, 400, null] }]);
    if (sql.startsWith('WITH RECURSIVE member_record_ancestors')) {
      expect(params).toEqual([[101, 300, 400], 22]);
      return rows([{ seed: '101' }]);
    }
    return rows([]);
  });
  await getRecord(101, recipient);
  const calls = mocks.query.mock.calls.map(([query]) => String(query));
  // Разворот всех допущенных проектов участника не запускается вовсе.
  expect(calls.some((query) => query.includes('member_project_context'))).toBe(false);
  const [, params] = mocks.query.mock.calls.find(([query]) => String(query).includes('cp.title AS "counterpartyName"'))!;
  // Карточке и каждой подписи связи — список «записи в допущенных проектах» из обхода вверх.
  expect((params as unknown[]).filter((value) => Array.isArray(value))).toEqual([[101], [101], [101], [101]]);
});

describe('project visibility input', () => {
  it('accepts top-level visibility for create and metadata-only update', () => {
    expect(recordCreateSchema.parse({ objectTypeKey: 'project', title: 'Closed', projectVisibility: { mode: 'private', userIds: [] } }).projectVisibility?.mode).toBe('private');
    expect(recordUpdateSchema.parse({ projectVisibility: { mode: 'selected', userIds: [22] } }).projectVisibility?.userIds).toEqual([22]);
  });

  it('rejects empty selection, invalid IDs and spoofed ownership even outside HTTP', () => {
    for (const input of [{ mode: 'selected', userIds: [] }, { mode: 'selected', userIds: [-1] },
      { mode: 'all', userIds: [], ownerId: 22 }, { mode: 'everyone', userIds: [] }]) {
      expect(() => normalizeProjectVisibility(input)).toThrow();
    }
  });

  it('deduplicates recipients and clears grants when visibility is no longer selected', () => {
    expect(normalizeProjectVisibility({ mode: 'selected', userIds: [22, 33, 22] })).toEqual({ mode: 'selected', userIds: [22, 33] });
    expect(normalizeProjectVisibility({ mode: 'private', userIds: [22] })).toEqual({ mode: 'private', userIds: [] });
  });
});

describe('transactional visibility writes', () => {
  it('omitted input remains public for legacy callers, with immutable creator persisted', async () => {
    await createProjectVisibility(db, 100, 7, creator.userId);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO project_access('), [100, 7, 11, 'all']);
  });

  it('closed system projects without a creator are refused before writes', async () => {
    await expect(createProjectVisibility(db, 100, 7, null, { mode: 'private', userIds: [] })).rejects.toMatchObject({ status: 400 });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('selected recipients must be active staff in the account before ACL writes', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ id: 22 }]));
    await expect(createProjectVisibility(db, 100, 7, 11, { mode: 'selected', userIds: [22, 33] })).rejects.toMatchObject({ status: 400 });
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.query.mock.calls[0]?.[0]).toContain("status = 'active' AND kind = 'staff'");
    expect(mocks.query.mock.calls[0]?.[1]).toEqual([7, [22, 33]]);
  });

  it('records creator implicitly and writes deduplicated grants on the same transaction', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ id: 22 }]));
    await createProjectVisibility(db, 100, 7, 11, { mode: 'selected', userIds: [22, 11, 22] });
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO project_access_users'), [100, 7, [22]]);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO project_access('), [100, 7, 11, 'selected']);
  });

  it.each(['member', 'admin', 'owner'] as const)('changed author with role %s cannot take the existing creator ACL', async role => {
    mocks.query.mockResolvedValueOnce(rows([{ id: 100 }])).mockResolvedValueOnce(rows([acl({ authorId: 22 })]))
      .mockResolvedValueOnce(rows([{ role, isStaff: true }]));
    await expect(saveProjectVisibility(db, 100, 7, 22, { mode: 'all', userIds: [] })).rejects.toMatchObject({ status: 403 });
    expect(mocks.query.mock.calls.every(([sql]) => !/^(UPDATE|INSERT|DELETE)/.test(sql))).toBe(true);
  });

  it('the creator can revoke recipients without transferring ACL ownership', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ id: 100 }])).mockResolvedValueOnce(rows([acl({ mode: 'selected', userIds: [22] })]))
      .mockResolvedValueOnce(rows([{ role: 'member', isStaff: true }]));
    expect(await saveProjectVisibility(db, 100, 7, 11, { mode: 'private', userIds: [] })).toEqual({
      before: { mode: 'selected', userIds: [22] }, after: { mode: 'private', userIds: [] },
    });
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM project_access_users'), [100, 7]);
    expect(mocks.query.mock.calls.some(([sql]) => /^UPDATE project_access SET owner_id/.test(sql))).toBe(false);
  });

  it('the legacy author establishes immutable ownership while holding a project lock', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ id: 100 }])).mockResolvedValueOnce(rows([acl({ hasAcl: false, mode: null, ownerId: null })]))
      .mockResolvedValueOnce(rows([{ role: 'member', isStaff: true }]));
    await saveProjectVisibility(db, 100, 7, 11, { mode: 'private', userIds: [] });
    expect(mocks.query.mock.calls[0]?.[0]).toContain('FOR UPDATE');
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO project_access('), [100, 7, 11, 'private']);
  });

  it('only an admin or owner may establish ownership when a legacy project has no author', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ id: 100 }])).mockResolvedValueOnce(rows([acl({ hasAcl: false, mode: null, ownerId: null, authorId: null })]))
      .mockResolvedValueOnce(rows([{ role: 'admin', isStaff: true }]));
    await saveProjectVisibility(db, 100, 7, 22, { mode: 'private', userIds: [] });
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO project_access('), [100, 7, 22, 'private']);
  });

  it('membership metadata reflects immutable owner instead of mutable author', async () => {
    mocks.query.mockResolvedValueOnce(rows([{}])).mockResolvedValueOnce(rows([acl({ authorId: 22, mode: 'selected', userIds: ['22'] })]));
    expect(await getProjectVisibility(100, recipient)).toEqual({ mode: 'selected', userIds: [22], ownerId: 11, canManage: false });
  });

  it('selected access requires someone besides the implicit creator', async () => {
    await expect(createProjectVisibility(db, 100, 7, 11, { mode: 'selected', userIds: [11] })).rejects.toMatchObject({ status: 400 });
    expect(mocks.query).not.toHaveBeenCalled();
  });
});

describe('uniform read and association protection', () => {
  it.each(['owner', 'admin', 'member'] as const)('%s has the explicit project privacy gate', role => {
    const params: unknown[] = [7];
    const scope = recordReadScopeSql({ ...recipient, role }, params);
    expect(params).toEqual([7, 22]);
    expect(scope).toContain('project_acl.owner_id IS DISTINCT FROM $2');
    expect(scope).toContain('project_grant.user_id = $2');
    expect(scope).toContain('record_locations context_location');
    if (role === 'member') {
      expect(scope).toContain('COALESCE(read_perm.can_view, true)');
      expect(scope).toContain("WHEN 'own'");
      expect(scope).toContain("WHEN 'team'");
    }
  });

  it('projects and every placement and ancestor restrict records, using a cycle-safe walk', () => {
    const sql = projectRecordScopeSql('$8', 'candidate');
    for (const association of ['candidate.id', 'child.project_id', 'child.parent_id', 'context_board.project_id']) expect(sql).toContain(association);
    expect(sql).not.toContain('is_primary');
    expect(sql).toContain('WITH RECURSIVE');
    expect(sql).toContain('UNION\n    SELECT linked.id');
    expect(projectMemberScopeSql('$8', 'candidate')).toContain('member_project_acl.mode = \'all\'');
    expect(projectVisibilitySql('NULL', '$8')).toContain('(NULL) IS NULL');
    expect(projectMemberScopeSql('$8', 'candidate')).toContain("member_staff.kind='staff'");
  });

  it('project access includes deleted/type restrictions and returns a normal not-found refusal', async () => {
    expect(await canAccessProject(100, { ...recipient, role: 'admin' })).toBe(false);
    await expect(assertProjectAccess(100, recipient)).rejects.toMatchObject({ status: 404 });
    expect(mocks.query.mock.calls[0]?.[0]).toContain("ot.key = 'project' AND r.deleted_at IS NULL");
    expect(mocks.query.mock.calls[0]?.[0]).toContain('project_acl.owner_id IS DISTINCT FROM $2');
    expect(mocks.query.mock.calls[1]?.[0]).toContain('AND NOT project_permission.can_view');
  });

  it('a collaborator cannot remove the last closed project association', async () => {
    mocks.query.mockResolvedValueOnce(rows([{}]));
    await expect(assertRecordPrivacyChange(db, 101, 22, { projectId: null, parentId: null })).rejects.toMatchObject({ status: 403 });
    expect(mocks.query.mock.calls[0]?.[1]).toEqual([101, 22, true, null, true, null]);
    expect(mocks.query.mock.calls[0]?.[0]).toContain('NOT EXISTS (SELECT 1 FROM new_context');
  });

  it('a board cannot lose an inherited closed project unless its creator releases it', async () => {
    mocks.query.mockResolvedValueOnce(rows([{}]));
    await expect(assertProjectScopeChange(db, 200, null, 22)).rejects.toMatchObject({ status: 403 });
    const [sql, params] = mocks.query.mock.calls[0]!;
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM destination_context');
    expect(sql).toContain('acl.owner_id IS DISTINCT FROM $3');
    expect(params).toEqual([200, null, 22]);
  });

  it('merge protection considers board-only and ancestor restrictions', async () => {
    mocks.query.mockResolvedValueOnce(rows([{}]));
    expect(await hasRestrictedProjectScope(101)).toBe(true);
    expect(mocks.query.mock.calls[0]?.[0]).toContain('JOIN records context_record');
    expect(mocks.query.mock.calls[0]?.[0]).toContain('JOIN boards context_board');
  });
});

describe('cloning protected board-only tasks', () => {
  it('preserves a private board-only project as the copy project reference', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ projectId: 200, sourceProjectRestricted: false }]));
    expect(await projectForRecordClone(101, { projectId: null, parentId: null })).toBe(200);
    expect(mocks.query.mock.calls[0]?.[1]).toEqual([101, null, null]);
    expect(mocks.query.mock.calls[0]?.[0]).toContain("acl.mode <> 'all'");
  });

  it('rejects copies when several private board projects would lose independent protection', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ projectId: 200, sourceProjectRestricted: false }, { projectId: 201, sourceProjectRestricted: false }]));
    await expect(projectForRecordClone(101, {})).rejects.toMatchObject({ status: 403 });
  });

  it('does not replace a different restricted explicit project with a board project', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ projectId: 200 }])).mockResolvedValueOnce(rows([{}]));
    await expect(projectForRecordClone(101, { projectId: 201 })).rejects.toMatchObject({ status: 403 });
  });

  it('retains the explicit project when all board restrictions are inherited by the copied parent', async () => {
    expect(await projectForRecordClone(101, { projectId: 201, parentId: 102 })).toBe(201);
    expect(mocks.query.mock.calls[0]?.[1]).toEqual([101, 102, 201]);
    expect(mocks.query.mock.calls[0]?.[0]).toContain('NOT EXISTS (SELECT 1 FROM clone_retained_context');
    expect(mocks.query.mock.calls[0]?.[0]).not.toContain('UNION ALL');
  });
});

describe('transitive nested project privacy', () => {
  const expectEveryEdge = (sql: string) => {
    expect(sql).toContain('JOIN records context_record ON context_record.id = context.id');
    expect(sql).toContain('context_record.parent_id');
    expect(sql).toContain('context_record.project_id');
    expect(sql).toContain('WHERE context_location.record_id = context_record.id');
    expect(sql).toContain('context_board.project_id');
    expect(sql).toContain('WHERE linked.id IS NOT NULL');
    expect(sql).not.toContain('UNION ALL');
  };

  it('a task follows its public subproject and board project onward to their private ancestors', () => {
    // Read gates precompute the same inheritance in reverse once per query.
    for (const sql of [projectRecordScopeSql('$2'), projectVisibilitySql('board.project_id', '$2'), projectMemberScopeSql('$2')]) {
      expect(sql).toContain('child.parent_id AS ancestor_id');
      expect(sql).toContain('child.project_id AS ancestor_id');
      expect(sql).toContain('context_location.record_id AS id, context_board.project_id AS ancestor_id');
      expect(sql).toContain('UNION\n    SELECT linked.id');
    }
  });

  it('merge, unlink and clone checks use the same transitive inheritance', async () => {
    await hasRestrictedProjectScope(101);
    expectEveryEdge(mocks.query.mock.calls[0]![0]);
    await assertRecordPrivacyChange(db, 101, 22, { projectId: null });
    expectEveryEdge(mocks.query.mock.calls[1]![0]);
    await projectForRecordClone(101, { projectId: 200 });
    expectEveryEdge(mocks.query.mock.calls[2]![0]);
  });

  it('a replacement clone project cannot discard the private ancestor of a public explicit project', async () => {
    mocks.query.mockResolvedValueOnce(rows([{ projectId: 201 }])).mockResolvedValueOnce(rows([{}]));
    await expect(projectForRecordClone(101, { projectId: 200 })).rejects.toMatchObject({ status: 403 });
    expect(mocks.query.mock.calls[1]?.[1]).toEqual([101, null, 201]);
    expectEveryEdge(mocks.query.mock.calls[1]![0]);
    expect(mocks.query.mock.calls[1]?.[0]).toContain('NOT EXISTS (SELECT 1 FROM clone_replacement_context');
  });
});

describe('metadata-only record update', () => {
  it('persists visibility, updates the timestamp and emits an audited record update', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT role')) return rows([{ role: 'member', isStaff: true }]);
      if (sql.includes('SELECT 1 FROM records r WHERE r.id=$1')) return rows([{}]);
      if (sql.includes('r.due_at AS "dueAt"')) return rows([{ typeKey: 'project', authorId: 11 }]);
      if (sql.includes('r.title AS "oldTitle"')) return rows([{ objectTypeKey: 'project', oldTitle: 'Closed', data: {} }]);
      if (sql.includes('pa.project_id IS NOT NULL')) return rows([acl()]);
      if (sql.includes('r.object_type_id AS "objectTypeId"')) return rows([{ id: 100, objectTypeKey: 'project', data: {} }]);
      if (sql.includes('count(*)::int AS n')) return rows([{ n: 0, minid: null }]);
      return rows([]);
    });
    await updateRecord(100, { projectVisibility: { mode: 'all', userIds: [] } }, 11);
    expect(mocks.query).toHaveBeenCalledWith('UPDATE records SET updated_at=now() WHERE id=$1', [100]);
    expect(mocks.emit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'record.updated', payload: { changed: ['projectVisibility'] }, actorId: 11 }));
    const audit = mocks.query.mock.calls.find(([sql]) => sql.includes("VALUES ($1,$2,'field_change',$3)"));
    expect(audit).toBeDefined();
    expect(JSON.parse(audit![1][2])).toEqual({ changes: [{ key: 'projectVisibility', label: 'Видимость проекта', old: { mode: 'private', userIds: [] }, new: { mode: 'all', userIds: [] } }] });
  });
});

/**
 * Жучок №221: входной экран документооборота читал записи четырьмя запросами,
 * и в каждом был рекурсивный обход закрытых проектов — его оценка (сотни тысяч)
 * включала JIT. Теперь список скрытых записей считается один раз и передаётся
 * в recordReadScopeSql; отбор обязан остаться тем же.
 */
describe('скрытые закрытыми проектами записи — списком заранее', () => {
  it('закрытых для зрителя проектов нет — один лёгкий запрос, без обхода и без транзакции', async () => {
    expect(await hiddenProjectRecordIds(22)).toEqual([]);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    const [sql, params] = mocks.query.mock.calls[0]!;
    expect(sql).toContain('project_acl.mode');
    expect(sql).not.toContain('WITH RECURSIVE');
    expect(params).toEqual([22]);
  });

  it('есть закрытый проект — обход от него с выключенным JIT, в ответе и вложенные записи', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('WITH RECURSIVE')) return rows([{ id: 200 }, { id: 301 }, { id: 302 }]);
      if (sql.includes('project_acl.mode')) return rows([{ project_id: 200 }]);
      return rows([]);
    });
    expect(await hiddenProjectRecordIds(22)).toEqual([200, 301, 302]);
    const statements = mocks.query.mock.calls.map(([sql]) => String(sql));
    expect(statements).toContain('SET LOCAL jit = off');
    const walk = mocks.query.mock.calls.find(([sql]) => String(sql).includes('WITH RECURSIVE'))!;
    // Вниз по всем связям, как в projectVisibilitySql: дочерние, проект, доска проекта.
    expect(walk[0]).toContain('child.parent_id AS ancestor_id');
    expect(walk[0]).toContain('child.project_id AS ancestor_id');
    expect(walk[0]).toContain('context_board.project_id AS ancestor_id');
    expect(walk[0]).toContain('SELECT unnest($1::bigint[])');
    expect(walk[1]).toEqual([[200]]);
  });

  it.each(['owner', 'admin', 'member'] as const)('recordReadScopeSql со списком: та же проверка типа, вместо обхода — сравнение (%s)', role => {
    const viewer = { ...recipient, role };
    const plain: unknown[] = [];
    const recursive = recordReadScopeSql(viewer, plain);
    expect(recursive).toContain('denied_project_context');

    const listed: unknown[] = ['first'];
    const scope = recordReadScopeSql(viewer, listed, { hiddenIds: [301, 302] });
    expect(scope).not.toContain('denied_project_context');
    // Номер смотрящего нужен в SQL только участнику (права роли на тип). Владельцу
    // и администратору его не кладём: параметр без ссылки из запроса Postgres
    // отвергает («bind message supplies 3 parameters…», CI 19.10.2026).
    if (role === 'member') {
      expect(scope).toContain('AND NOT (r.id = ANY($3::bigint[]))');
      expect(listed).toEqual(['first', 22, [301, 302]]);
    } else {
      expect(scope).toContain('AND NOT (r.id = ANY($2::bigint[]))');
      expect(listed).toEqual(['first', [301, 302]]);
    }
    // Каждый положенный параметр запрос использует.
    for (let i = 2; i <= listed.length; i += 1) expect(scope).toContain(`$${i}`);
    // Права роли member на тип записи — те же, что без списка.
    expect(scope.includes('read_perm.can_view')).toBe(role !== 'owner');
    expect(recursive.includes('read_perm.can_view')).toBe(role !== 'owner');
  });

  it('пустой список — условия на закрытые проекты нет вовсе', () => {
    const params: unknown[] = [];
    expect(recordReadScopeSql({ ...recipient, role: 'admin' }, params, { hiddenIds: [] })).toContain("read_perm.role='admin' AND NOT read_perm.can_view");
    expect(params).toEqual([]);
  });
});
