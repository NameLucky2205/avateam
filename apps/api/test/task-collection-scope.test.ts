import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/records.js';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../src/db.js', () => ({
  pool: { query: mocks.query }, tx: vi.fn(), bypassQuery: mocks.query,
  bypassConnect: vi.fn(), currentAccountId: () => 7,
  runWithAccount: (_id: number, fn: () => unknown) => fn(),
}));
vi.mock('../src/metamodel.js', () => ({
  accountId: async () => 7,
  accountTimezone: async () => 'Asia/Yakutsk',
  getObjectTypeByKey: async (key: string) => ({ id: key === 'task' ? 11 : 12, key, fields: [], status_set_id: 20 }),
}));
// Здесь проверяется SQL личного среза; загрузка личности и матрица ролей
// проверяются отдельными permission-context/permission-role-boundaries сьютами.
vi.mock('../src/permission-context.js', () => ({
  runWithActorPermissions: (_id: number, operation: () => unknown) => operation(),
  customPermissionReadSql: () => '',
  hasPermissionRole: () => false,
  permissionRoleAllows: () => true,
  permissionRoleScope: () => 'all',
  currentPermissionActor: () => null,
  auditPermissionChange: vi.fn(),
}));
vi.mock('../src/permissions.js', () => ({
  can: async () => true,
  rowScopeSql: () => 'TRUE',
  fieldRuleCache: () => async () => [],
  applyFieldViewRules: (_rules: unknown[], data: unknown) => data,
  // Права на поля (жучки №235–237): в этих тестах скрытых полей нет.
  assertFieldsViewable: async () => undefined,
  hiddenFieldKeys: async () => new Set<string>(),
  hiddenKeysOf: () => new Set<string>(),
  redactFeedActions: (actions: unknown[]) => actions,
  visibleFieldChanges: (changes: unknown) => (Array.isArray(changes) ? changes : []),
  visibleDataSql: (_role: unknown, _type: string, _key: string, expr: string) => expr,
}));
vi.mock('../src/dev/project-access.js', () => ({
  projectRecordScopeSql: (param: string, alias = 'r') => `${alias}.author_id IS DISTINCT FROM ${param}`,
  projectMemberScopeSql: () => 'FALSE',
  projectVisibilitySql: (_field: string, param: string) => `${param} > 0`,
  // Закрытые проекты — списком заранее (readScopeOf): запись 5 скрыта.
  readScopeOf: async () => ({ hiddenIds: [5] }),
  ownReadScope: async () => ({ hiddenIds: [5] }),
  notHiddenSql: (id: string, hidden: number[], params: unknown[]) => `${id} <> ALL($${params.push(hidden)}::bigint[])`,
  assertProjectAccess: async () => undefined,
}));
vi.mock('../src/user-timezone.js', () => ({
  userTimezone: async () => 'Asia/Yakutsk',
  datesTimeZone: async () => 'Asia/Yakutsk',
}));

import { countRecordsByBuckets, listMyRecordsForDay, listRecords, searchRecordsByFilter } from '../src/records.js';
import { getEvents } from '../src/calendar/model.js';
import { boardCards, boardTaskPage, listBoards, myCards } from '../src/dev/boards.js';
import { searchRecords } from '../src/search.js';
import { getOverview } from '../src/overview.js';
import { buildBase, runReport, type ReportConfig } from '../src/reports.js';
import { drillDownRecords } from '../src/reports-drill.js';

const owner: Viewer = { userId: 81, role: 'owner', isStaff: true };
const from = new Date('2026-10-01T00:00:00Z');
const to = new Date('2026-11-01T00:00:00Z');

function assertBindings(sql: string, params: unknown[] = []): void {
  const indexes = [...new Set([...sql.matchAll(/\$(\d+)/g)].map(match => Number(match[1])))].sort((a, b) => a - b);
  expect(indexes, sql).toEqual(params.map((_, index) => index + 1));
}
function expectExecutor(sql: string, params: unknown[], id = 81): void {
  expect(sql).toContain("task_executor.role = 'assignee'");
  const idx = Number(/task_executor.user_id = \$(\d+)/.exec(sql)?.[1]);
  expect(params[idx - 1]).toBe(id);
  assertBindings(sql, params);
}

/**
 * Исполнитель плитки Обзора: «сейчас» — общий срез task_executor, «было» —
 * исполнитель на момент сравнения по ленте (overview-asof.ts, GitLab #47).
 * Оба — только роль «исполнитель» и тот же человек.
 */
function expectTaskExecutor(sql: string, params: unknown[], id = 81): void {
  if (!sql.includes('FROM record_actions aa')) { expectExecutor(sql, params, id); return; }
  expect(sql).toContain("aa.payload->>'role' = 'assignee'");
  expect(sql).toContain("ra.role = 'assignee'");
  const idx = Number(/ra\.user_id = \$(\d+)::bigint/.exec(sql)?.[1]);
  expect(params[idx - 1]).toBe(id);
  assertBindings(sql, params);
}

beforeEach(() => {
  mocks.query.mockReset();
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    // pg сериализует bind-параметры в момент query; следующий LIMIT/OFFSET
    // не должен менять сохранённый снимок параметров предыдущего COUNT.
    mocks.query.mock.calls.at(-1)![1] = [...params];
    if (sql.includes('SELECT id FROM users')) return { rows: [{ id: params[1] }] };
    if (sql.includes('SELECT project_id AS')) return { rows: [{ projectId: null }] };
    if (/SELECT\s+(?:count|COUNT)\(/.test(sql)) return { rows: [{ n: 0, total: 0, b0: 0 }] };
    if (sql.includes('AS pipeline')) return { rows: [{ pipeline: 0, won: 0, lost: 0 }] };
    return { rows: [] };
  });
});

describe('единый срез исполнителя в коллекциях', () => {
  it('обычный список и Мой день исключают авторство/наблюдение как личное назначение', async () => {
    await listRecords('task', owner);
    await listMyRecordsForDay('task', owner, { limit: 10 });
    for (const [sql, params] of mocks.query.mock.calls) expectExecutor(sql, params);
    mocks.query.mockClear();
    await listRecords('deal', owner);
    expect(mocks.query.mock.calls[0]![0]).not.toContain('task_executor');
  });

  it('DSL список, total и счётчики папок связаны одним предикатом исполнения', async () => {
    await searchRecordsByFilter(owner, { objectTypeKey: 'task', page: 2, limit: 10 });
    await countRecordsByBuckets(owner, { objectTypeKey: 'task', buckets: { all: null } });
    for (const [sql, params] of mocks.query.mock.calls) expectExecutor(sql, params);
    expect(mocks.query.mock.calls).toHaveLength(3);
  });

  it('все задачи доступны явным выбором, RBAC при этом сохраняется', async () => {
    await searchRecordsByFilter(owner, { objectTypeKey: 'task', taskScope: 'all' });
    for (const [sql, params] of mocks.query.mock.calls) {
      expect(sql).not.toContain('task_executor');
      // Права чтения на месте: закрытые проекты — готовым списком.
      expect(sql).toContain('NOT (r.id = ANY(');
      assertBindings(sql, params);
    }
  });

  it('личный календарь использует исполнителя, а встречи остаются владельца', async () => {
    await getEvents(owner, from, to);
    const task = mocks.query.mock.calls.find(([sql]) => sql.includes('statusColor'))!;
    expectExecutor(task[0], task[1]);
    const meeting = mocks.query.mock.calls.find(([sql]) => sql.includes('FROM calendar_events'))!;
    expect(meeting[0]).toContain('owner_user_id = $4');
    expect(meeting[1][3]).toBe(81);
    for (const [sql, params] of mocks.query.mock.calls) assertBindings(sql, params);
  });

  it('календарь выбранного сотрудника меняет задачи и сохраняет личные встречи', async () => {
    await getEvents(owner, from, to, 'mine', undefined, { taskScope: 'user', taskUserId: 82 });
    const task = mocks.query.mock.calls.find(([sql]) => sql.includes('statusColor'))!;
    expectExecutor(task[0], task[1], 82);
    const meeting = mocks.query.mock.calls.find(([sql]) => sql.includes('FROM calendar_events'))!;
    expect(meeting[1][3]).toBe(81);
  });

  it('глобальный поиск сужает только task и применяет тот же срез к total', async () => {
    await searchRecords('условия', owner);
    for (const [sql, params] of mocks.query.mock.calls) {
      expectExecutor(sql, params);
      expect(sql).toContain("task_type.key = 'task'");
    }
  });

  it('задачи Обзора и ближайшие сроки используют исполнителя, сделки сохраняют scope', async () => {
    await getOverview(owner, { period: 'week', scope: 'all' });
    const taskAggregates = mocks.query.mock.calls.filter(([sql, params]) => /SELECT\s+(?:count|COUNT)\(/.test(sql) && params[1] === 11);
    expect(taskAggregates).toHaveLength(6);
    for (const [sql, params] of taskAggregates) expectTaskExecutor(sql, params);
    const upcoming = mocks.query.mock.calls.find(([sql]) => sql.includes('LIMIT 10') && sql.includes('ot.key AS'))!;
    expectExecutor(upcoming[0], upcoming[1]);
    const financial = mocks.query.mock.calls.find(([sql]) => sql.includes('AS "withAmount"'))!;
    expect(financial[0]).not.toContain('task_executor');
    for (const [sql, params] of mocks.query.mock.calls) assertBindings(sql, params);
  });

  it.each(['mine', 'all'] as const)('страницы списка досок сохраняют срез %s после 300-й задачи', async scope => {
    await boardTaskPage(owner, { scope, offset: 400, includeDone: false });
    const [sql, params] = mocks.query.mock.calls[0]!;
    assertBindings(sql, params);
    expect(params).toEqual([7, scope === 'all' ? null : 81, false, [5], [5], 100, 400]);
    expect(sql).toContain('$2::bigint IS NULL OR EXISTS');
    expect(sql).toContain("ra.role = 'assignee'");
    expect(sql).toContain('picked.priority ASC NULLS LAST, picked."dueAt" ASC NULLS LAST, picked.id');
  });

  it('Мои задачи досок исключают participant и auditor', async () => {
    await myCards(81, false, owner);
    expect(mocks.query.mock.calls[0]![0]).toContain("ra.role = 'assignee'");
    const [sql, params] = mocks.query.mock.calls[0]!;
    assertBindings(sql, params);
  });

  it('«Мои задачи» досок открытость считают как «Задачи → Мои» — со статусом Planfix (GitLab #147)', async () => {
    const { RECORD_OPEN_SQL } = await import('../src/record-open.js');
    await myCards(81, false, owner);
    const [sql] = mocks.query.mock.calls[0]!;
    expect(sql).toContain(`$3::boolean OR ${RECORD_OPEN_SQL}`);
    expect(sql).toContain(`${RECORD_OPEN_SQL} AS "statusActive"`);
    expect(sql).not.toContain('s.active IS DISTINCT FROM false');
  });

  it('Мой день остаётся личным при просмотре всех задач и другого сотрудника', async () => {
    for (const options of [{ taskScope: 'all' as const }, { taskScope: 'user' as const, taskUserId: 82 }]) {
      mocks.query.mockClear();
      await getOverview(owner, { period: 'week', scope: 'all', ...options });
      const personal = mocks.query.mock.calls.filter(([sql, params]) => params[1] === 11
        && sql.includes('ORDER BY r.due_at ASC NULLS LAST, r.id DESC LIMIT $'));
      expect(personal).toHaveLength(2);
      for (const [sql, params] of personal) expectExecutor(sql, params, 81);
      const aggregates = mocks.query.mock.calls.filter(([sql, params]) => params[1] === 11 && /SELECT\s+(?:count|COUNT)\(/.test(sql));
      expect(aggregates).toHaveLength(6);
      for (const [sql, params] of aggregates) {
        if (options.taskScope === 'all') expect(sql).not.toContain('task_executor');
        else expectTaskExecutor(sql, params, 82);
      }
    }
  });

  it('карточки доски без среза в запросе — все задачи доски, как на экране и в MCP (GitLab #148)', async () => {
    await boardCards(33, owner);
    for (const [sql, params] of mocks.query.mock.calls) {
      expect(sql).not.toContain('task_executor');
      assertBindings(sql, params);
    }
    mocks.query.mockClear();
    await listBoards(undefined, owner);
    for (const [sql] of mocks.query.mock.calls) expect(sql).not.toContain('task_executor');
  });

  it('клиенту без среза в запросе — его задачи: «все» ему недоступно (GitLab #148)', async () => {
    const client: Viewer = { userId: 90, role: 'member', isStaff: false };
    await boardCards(33, client);
    const [sql, params] = mocks.query.mock.calls.find(([query]) => query.includes('AS "subtaskPreview"'))!;
    expectExecutor(sql, params, 90);
  });

  it('карточки доски и превью подзадач применяют выбранный срез до LIMIT', async () => {
    await boardCards(33, owner, { taskScope: 'mine' });
    const [sql, params] = mocks.query.mock.calls.find(([query]) => query.includes('AS "subtaskPreview"'))!;
    expectExecutor(sql, params);
    // Срез считается один раз на доску (vis): и карточки, и подзадачи берутся
    // только из видимых, а превью нумеруется уже после среза — «до LIMIT».
    expect(sql.match(/task_executor.role = 'assignee'/g)).toHaveLength(1);
    expect(sql).toContain("'role', ra.role");
    expect(sql).toMatch(/vis AS MATERIALIZED[\s\S]*task_executor[\s\S]*kids AS[\s\S]*row_number\(\)[\s\S]*JOIN vis ON vis\.id = ch\.id/);
    expect(sql).toMatch(/FILTER \(WHERE rn <= 3\)/);
    expect(sql).toMatch(/FROM loc l[\s\S]*JOIN vis ON vis\.id = r\.id/);
  });

  it('счётчик доски использует выбранного исполнителя независимо от видимости проекта', async () => {
    await listBoards(undefined, owner, { taskScope: 'user', taskUserId: 82 });
    const [sql, params] = mocks.query.mock.calls.find(([query]) => query.includes('AS "cardCount"'))!;
    expectExecutor(sql, params, 82);
    expect(sql).toMatch(/ls.active IS DISTINCT FROM false[\s\S]*task_executor[\s\S]*AS "cardCount"/);
    const projectFilter = sql.slice(sql.indexOf('WHERE b.account_id'));
    expect(projectFilter).not.toContain('task_executor');
  });

  const report: ReportConfig = {
    objectTypeKey: 'task', dimension: { kind: 'status' },
    metric: { kind: 'count' }, chartType: 'table',
  };

  it('задачи отчёта по умолчанию мои, явные другие типы сохраняют прежнюю выборку', async () => {
    const mine = await buildBase(report, owner);
    expectExecutor(mine.where, mine.params);
    const mixed = await buildBase({ ...report, objectTypeKey: null }, owner);
    expectExecutor(mixed.where, mixed.params);
    expect(mixed.where).toContain("task_type.key = 'task'");
    const deals = await buildBase({ ...report, objectTypeKey: 'deal' }, owner);
    expect(deals.where).not.toContain('task_executor');
    assertBindings(deals.where, deals.params);
  });

  it('плоский отчёт, его total и drill применяют одного выбранного исполнителя', async () => {
    const opts = { taskScope: 'user' as const, taskUserId: 82 };
    await runReport(report, owner, opts);
    await drillDownRecords(report, owner, opts, 'В работе', null);
    for (const [sql, params] of mocks.query.mock.calls.filter(([sql]) => !sql.includes('SELECT id FROM users'))) {
      expectExecutor(sql, params, 82);
    }
  });

  it('сводный отчёт и детализация снимают только фильтр исполнения при явном all', async () => {
    const config = { ...report, dimension2: { kind: 'assignee' as const } };
    await runReport(config, owner, { taskScope: 'all' });
    await drillDownRecords(config, owner, { taskScope: 'all' }, 'В работе', 'Антон');
    for (const [sql, params] of mocks.query.mock.calls) {
      expect(sql).not.toContain('task_executor');
      expect(sql).toContain('r.author_id IS DISTINCT FROM');
      assertBindings(sql, params);
    }
  });
});
