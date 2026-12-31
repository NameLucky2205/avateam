import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(), getRecord: vi.fn(), boardAccess: vi.fn(), addComment: vi.fn(),
  time: vi.fn(), tokens: vi.fn(), commit: vi.fn(), setLocal: vi.fn(), readScope: vi.fn(),
}));
vi.mock('../src/db.js', () => ({
  pool: { query: mocks.query },
  currentAccountId: () => 7,
  // Отчёты разработки идут в транзакции с SET LOCAL jit = off (GitLab #141):
  // сам SET в проверки запросов не попадает.
  tx: async (fn: (client: { query: typeof mocks.query }) => Promise<unknown>) => fn({
    query: ((sql: string, params?: unknown[]) => (/^SET LOCAL/.test(sql)
      ? Promise.resolve(mocks.setLocal(sql)).then(() => ({ rows: [], rowCount: 0 }))
      : mocks.query(sql, params))) as typeof mocks.query,
  }),
}));
// accountTimezone — граница «просрочено» (overdue.ts) считается в поясе организации.
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 7, accountTimezone: async () => 'Europe/Moscow' }));
vi.mock('../src/records.js', () => ({
  getRecord: mocks.getRecord, recordVisibleTo: async () => true,
  isRecordAuditor: async () => false, addComment: mocks.addComment,
  recordReadScopeSql: mocks.readScope,
}));
vi.mock('../src/dev/boards.js', () => ({ assertBoardAccess: mocks.boardAccess }));
vi.mock('../src/permissions.js', () => ({
  can: async () => true,
  // Права на поля: в этих тестах скрытых полей нет — выражение как есть.
  visibleDataSql: (_role: unknown, _type: string, _key: string, expr: string) => expr,
}));
vi.mock('../src/time.js', () => ({ addTimeEntry: mocks.time, MAX_MINUTES: 10080 }));
vi.mock('../src/agent-usage.js', () => ({ logTokens: mocks.tokens, MAX_TOKENS_PER_ENTRY: 1000000, MAX_CACHED_PER_ENTRY: 1000000 }));
vi.mock('../src/record-commits.js', () => ({ attachCommit: mocks.commit }));
vi.mock('../src/mcp/planning.js', () => ({ planningTools: [] }));
vi.mock('../src/search.js', () => ({}));
vi.mock('../src/record-page/model.js', () => ({}));
import { listNotifications, notificationDigest, notify, notifyMany } from '../src/notifications.js';
import { listLinks, ganttLinks } from '../src/links.js';
import { getUserActivity } from '../src/user-activity.js';
import { developerReport, managerReport, executiveReport, flowMetrics } from '../src/dev/reports.js';
import { findTool } from '../src/mcp/tools.js';
import { projectRecordScopeSql } from '../src/dev/project-access.js';

const viewer: Viewer = { userId: 81, role: 'admin', isStaff: true };
const row = (rows: unknown[]) => ({ rows, rowCount: rows.length });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('u.permission_role_id')) return row([{ roleId: null, active: null, status: 'active' }]);
    if (sql.startsWith('SELECT role,is_staff')) return row([{ role: 'admin', isStaff: true }]);
    return row([]);
  });
  mocks.readScope.mockImplementation((viewer: Viewer, params: unknown[], opts: { hiddenIds?: readonly number[] } = {}) => {
    params.push(viewer.userId);
    const own = `AND r.id <> $${params.length}`;
    if (!opts.hiddenIds?.length) return own;
    params.push(opts.hiddenIds);
    return `${own} AND NOT (r.id = ANY($${params.length}))`;
  });
  mocks.boardAccess.mockResolvedValue(undefined);
});

describe('private project information in secondary views', () => {
  it('filters notification text, unread count and digest with the recipient, before limits/aggregation', async () => {
    // Уведомления теперь получают приватность через общий компилятор чтения.
    // Здесь проверяем его фактический private-project SQL; остальные слои
    // полной матрицы отдельно проверяет notification-access.test.ts.
    mocks.readScope.mockImplementation((viewer: Viewer, params: unknown[]) =>
      `AND ${projectRecordScopeSql(`$${params.push(viewer.userId)}`)}`);
    await listNotifications(81, 20);
    await notificationDigest(81);
    const reads = mocks.query.mock.calls.filter(([sql]) => String(sql).includes('FROM notifications n'));
    expect(reads).toHaveLength(3);
    for (const [sql, params] of reads) {
      expect(sql).toContain('n.record_id IS NULL OR');
      expect(sql).toContain('r.deleted_at IS NULL');
      expect(sql).toContain('project_acl.mode');
      expect(sql).toContain(`project_acl.owner_id IS DISTINCT FROM $${params.length}`);
      expect(params[0]).toBe(81);
      expect(params[params.length - 1]).toBe(81);
    }
    const sql = reads[0]![0] as string;
    expect(sql.indexOf('project_acl.mode')).toBeLessThan(sql.indexOf('LIMIT $2'));
  });

  it('queues record notifications only for recipients who can read the project', async () => {
    await notify(7, 81, 'mention', 'Private title', 12);
    await notifyMany(7, [81, 82], 'comment', 'Private title', 12);
    for (const [sql, params] of mocks.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO notifications'))) {
      expect(sql).toContain('r.account_id=$1');
      expect(sql).toContain('project_acl.owner_id IS DISTINCT FROM uid');
      expect(params[4]).toBe(12);
    }
    expect(mocks.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO notifications'))).toHaveLength(2);
  });

  it('filters the other record of explicit and derived links, and both ends of Gantt links', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('u.permission_role_id')) return row([{ roleId: null, active: null, status: 'active' }]);
      if (sql.startsWith('SELECT role,is_staff')) return row([{ role: 'admin', isStaff: true }]);
      if (sql.trimStart().startsWith('SELECT project_acl.project_id FROM project_access')) return row([{ project_id: 999 }]);
      if (sql.includes('denied_project_context') && sql.includes('unnest($1::bigint[])')) return row([{ id: 999 }, { id: 1001 }]);
      return row([]);
    });
    await listLinks(12, viewer);
    await ganttLinks('task', viewer);
    expect(mocks.query.mock.calls[0]![0]).toContain('WHERE (l.from_id=$1 OR l.to_id=$1)');
    expect(mocks.query.mock.calls[0]![0]).toContain('project_acl.owner_id IS DISTINCT FROM $2');
    expect(mocks.query.mock.calls[0]![1]).toEqual([12, 81]);
    expect(mocks.query.mock.calls[1]![1]).toEqual([12, 50, 81]);
    const aclCall = mocks.query.mock.calls.find(
      ([q]) => typeof q === 'string' && q.trimStart().startsWith('SELECT project_acl.project_id FROM project_access'),
    );
    expect(aclCall).toBeDefined();
    expect(aclCall![1]).toEqual([81]);
    const ganttCall = mocks.query.mock.calls.find(
      ([q]) => typeof q === 'string' && q.includes('FROM record_links l') && q.includes('JOIN records rf'),
    );
    expect(ganttCall).toBeDefined();
    const sql = ganttCall![0] as string;
    const params = ganttCall![1] as unknown[];
    expect(sql).toContain('WHERE r.id = rf.id');
    expect(sql).toContain('WHERE r.id = rt.id');
    expect(sql).toContain('NOT (r.id = ANY(');
    expect(params).toContainEqual([999, 1001]);
  });

  it('filters activity events before totals and pagination using the reader, not the target user', async () => {
    mocks.query.mockResolvedValueOnce(row([{ id: 22 }]));
    await getUserActivity(viewer, 22, { days: 30, kind: 'navigation', page: 2 });
    const summary = mocks.query.mock.calls[1]!;
    const items = mocks.query.mock.calls[2]!;
    expect(summary[0]).toContain('project_acl.owner_id IS DISTINCT FROM $4');
    expect(summary[1]).toEqual([7, 22, 30, 81]);
    expect(items[0]).toContain("WHERE ($5='all' OR e.kind=$5)");
    expect(items[1]).toEqual([7, 22, 30, 81, 'navigation', 50]);
  });
});

describe('development report visibility', () => {
  it('checks private boards before computing reports', async () => {
    mocks.boardAccess.mockRejectedValue(Object.assign(new Error('Доска не найдена'), { status: 404 }));
    await expect(managerReport(3, viewer)).rejects.toMatchObject({ status: 404 });
    await expect(flowMetrics(3, viewer)).rejects.toMatchObject({ status: 404 });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  // Закрытые проекты считаются одним запросом заранее (GitLab #141): он
  // проверяется отдельно, остальные — запросы самого отчёта.
  const isHiddenLookup = (sql: unknown): boolean => String(sql).includes('FROM project_access project_acl');
  const reportCalls = () => mocks.query.mock.calls
    .filter(([sql]) => !isHiddenLookup(sql) && !String(sql).includes('denied_project_context'));

  it('scopes every developer and manager query, including closed totals and WIP', async () => {
    await developerReport(22, viewer);
    await managerReport(3, viewer);
    // Седьмой запрос — основание отчёта руководителя: по каким задачам посчитано (GitLab #361).
    expect(reportCalls()).toHaveLength(7);
    for (const [sql, params] of reportCalls()) {
      expect(sql).toContain('AND r.id <> $3');
      expect(params[2]).toBe(viewer.userId);
    }
    // Закрытые проекты ищутся для смотрящего, а не для того, чей отчёт открыт.
    const lookups = mocks.query.mock.calls.filter(([sql]) => isHiddenLookup(sql));
    expect(lookups).toHaveLength(2);
    for (const [, params] of lookups) expect(params).toEqual([viewer.userId]);
  });

  it('scopes flow metrics before aggregates and hides private board metadata in executive view', async () => {
    mocks.query.mockImplementation(async (sql: string) => (isHiddenLookup(sql) ? row([]) : row([{ n: 0 }])));
    await flowMetrics(3, viewer);
    for (const [sql, params] of reportCalls()) {
      expect(sql).toContain('AND r.id <> $3');
      expect(params).toEqual([3, 7, 81]);
    }
    mocks.query.mockReset().mockResolvedValue(row([]));
    await executiveReport(viewer);
    expect(reportCalls()).toHaveLength(1);
    const [sql, params] = reportCalls()[0]!;
    // Проект доски проверяется теми же правами чтения, что и карточки.
    expect(sql).toContain('AND r.account_id = $1 AND r.deleted_at IS NULL AND r.id <> $2');
    expect(params).toEqual([7, 81]);
  });

  it('cuts boards and cards of private projects with the precomputed hidden list, without JIT', async () => {
    // Смотрящему закрыт проект 500; его доска и карточки — записи 500 и 501.
    mocks.query.mockImplementation(async (sql: string) => {
      if (isHiddenLookup(sql)) return row([{ project_id: 500 }]);
      if (String(sql).includes('denied_project_context')) return row([{ id: 500 }, { id: 501 }]);
      return row([]);
    });
    await executiveReport(viewer);
    const [sql, params] = reportCalls().find(([text]) => String(text).includes('open_boards'))!;
    expect(sql).toContain('AND NOT (r.id = ANY($3))');
    expect(sql).not.toContain('WITH RECURSIVE');
    expect(params).toEqual([7, 81, [500, 501]]);
    // Компиляция JIT съедала 3,3 из 3,6 с у «Руководству» (боевой, 21.10.2026).
    expect(mocks.setLocal).toHaveBeenCalledWith('SET LOCAL jit = off');
  });
});

describe('MCP private record operations', () => {
  it.each([
    ['take_in_work', { recordId: 12 }], ['log_time', { recordId: 12, minutes: 5 }],
    ['log_tokens', { recordId: 12, tokensIn: 10 }], ['link_commit', { recordId: 12, url: 'https://example.com/commit/123' }],
  ])('refuses %s before its side effect when the record cannot be read', async (name, args) => {
    mocks.getRecord.mockResolvedValue(null);
    await expect(findTool(name as string)!.handler(args, viewer)).rejects.toMatchObject({ status: 404 });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
    expect(mocks.time).not.toHaveBeenCalled();
    expect(mocks.tokens).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it('filters mention records and hidden comments for clients', async () => {
    await findTool('list_mentions')!.handler({}, { ...viewer, isStaff: false });
    expect(mocks.query.mock.calls[0]![0]).toContain('AND r.id <> $4');
    expect(mocks.query.mock.calls[0]![0]).toContain('AND NOT ra.is_hidden');
    expect(mocks.query.mock.calls[0]![1]).toEqual([7, 81, 20, 81]);
  });
});
