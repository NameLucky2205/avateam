import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadScope } from '../dev/project-access.js';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(async () => 7),
  readScopeOf: vi.fn(async (): Promise<ReadScope> => ({ hiddenIds: [] })),
}));

vi.mock('../db.js', async (orig) => ({ ...(await orig<object>()), pool: { query: mocks.query } }));
vi.mock('../metamodel.js', async (orig) => ({ ...(await orig<object>()), accountId: mocks.accountId }));
vi.mock('../dev/project-access.js', async (orig) => ({
  ...(await orig<typeof import('../dev/project-access.js')>()),
  readScopeOf: mocks.readScopeOf,
}));

import { countInboundLog, listInboundLog } from './inbound-log.js';

const ADMIN: Viewer = { userId: 10, role: 'admin', isStaff: true };
const MEMBER: Viewer = { userId: 20, role: 'member', isStaff: true };
const CLIENT: Viewer = { userId: 30, role: 'member', isStaff: false };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountId.mockResolvedValue(7);
  mocks.readScopeOf.mockResolvedValue({ hiddenIds: [101, 102] });
  mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('журнал входящих — RBAC и исключение удалённых записей (#571)', () => {
  it('listInboundLog применяет recordReadScopeSql, r.deleted_at IS NULL, NOT a.is_deleted и видимость контакта/организации для admin', async () => {
    await listInboundLog(ADMIN, { channel: null, teamId: null }, 50);

    expect(mocks.query).toHaveBeenCalledTimes(1);
    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];

    expect(sql).toContain('r.deleted_at IS NULL');
    expect(sql).toContain('NOT a.is_deleted');
    expect(sql).toContain('r.account_id = $2');
    expect(sql).toContain('m.account_id = r.account_id');
    // Администратор: закрытые проекты (hiddenIds) + матрица can_view
    expect(sql).toContain('NOT (r.id = ANY(');
    expect(sql).toContain("read_perm.role='admin' AND NOT read_perm.can_view");
    // Контакт (p) и организация (o) также фильтруются по account_id, deleted_at и recordReadScopeSql
    expect(sql).toContain('LEFT JOIN records p ON p.id = d.person_id AND p.account_id = $2 AND p.deleted_at IS NULL');
    expect(sql).toContain('NOT (p.id = ANY(');
    expect(sql).toContain('read_perm.object_type_id=p.object_type_id');
    expect(sql).toContain('LEFT JOIN records o ON o.id = COALESCE(d.org_id, p.counterparty_id) AND o.account_id = $2 AND o.deleted_at IS NULL');
    expect(sql).toContain('NOT (o.id = ANY(');
    expect(sql).toContain('read_perm.object_type_id=o.object_type_id');
    expect(params).toContain(7);
    expect(params).toContainEqual([101, 102]);
  });

  it('countInboundLog применяет те же права чтения и фильтры удаления, что и listInboundLog', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ channel: 'email', n: 3 }], rowCount: 1 });
    const counts = await countInboundLog(ADMIN, { channel: 'email', teamId: 5 });

    expect(counts).toEqual({ all: 3, byChannel: { email: 3 } });
    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(sql).toContain('NOT a.is_deleted');
    expect(sql).toContain('NOT (r.id = ANY(');
    expect(sql).toContain("read_perm.role='admin' AND NOT read_perm.can_view");
    expect(sql).toContain('a.channel =');
    expect(sql).toContain('r.team_id =');
    expect(params).toContain('email');
    expect(params).toContain(5);
    expect(params).toContainEqual([101, 102]);
  });

  it('member ограничен и recordReadScopeSql (can_view / row_scope / hiddenIds), и авторством/назначением', async () => {
    mocks.readScopeOf.mockResolvedValueOnce({ hiddenIds: [999], memberProjectIds: [50] });
    await listInboundLog(MEMBER, { channel: null, teamId: null }, 25);

    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('COALESCE(read_perm.can_view, true)');
    expect(sql).toContain('NOT (r.id = ANY(');
    expect(sql).toContain('r.author_id =');
    expect(sql).toContain('record_assignees ra');
    expect(sql).toContain('NOT (p.id = ANY(');
    expect(sql).toContain('NOT (o.id = ANY(');
    expect(params).toContain(MEMBER.userId);
    expect(params).toContainEqual([999]);
  });

  it('внешний пользователь (!isStaff) не получает скрытые действия и внутренние цели', async () => {
    mocks.readScopeOf.mockResolvedValueOnce({ hiddenIds: [] });
    await listInboundLog(CLIENT, { channel: null, teamId: null }, 10);

    const [sql] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('NOT a.is_hidden');
    expect(sql).toContain("internal_type.key='goal'");
  });
});
