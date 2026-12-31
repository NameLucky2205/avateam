import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getOverview, getOverviewRecords, type OverviewOptions } from './overview.js';
import { getFunnel } from './records/funnel.js';

const { query, hidden } = vi.hoisted(() => ({ query: vi.fn(), hidden: new Set<string>() }));
vi.mock('./db.js', () => ({ pool: { query } }));
vi.mock('./metamodel.js', () => ({
  accountId: async () => 4,
  getObjectTypeByKey: async (key: string) => ({ id: key === 'task' ? 8 : 9, status_set_id: 17, fields: [] }),
}));
vi.mock('./permissions.js', () => ({ hiddenFieldKeys: async () => hidden }));
vi.mock('./user-timezone.js', () => ({ datesTimeZone: async () => 'Asia/Yakutsk' }));
vi.mock('./records/scope.js', () => ({
  recordReadScopeSql: (viewer: { userId: number }, params: unknown[]) =>
    `AND visible_to(r.id, $${params.push(viewer.userId)})`,
}));
vi.mock('./records.js', async () => import('./records/scope.js'));

const viewer = { userId: 31, role: 'member' as const, isStaff: true };
const opts: OverviewOptions = { period: 'week', scope: 'team', teamId: 12, now: new Date('2026-12-10T18:00:00Z') };
const filter = { ...opts, page: 1, limit: 25 };

function lastQuery(): [string, unknown[]] {
  const [sql, params] = query.mock.calls.at(-1)!;
  const bindings = [...new Set([...sql.matchAll(/\$(\d+)/g)].map((hit) => Number(hit[1])))];
  expect(bindings.sort((a, b) => a - b)).toEqual(params.map((_: unknown, i: number) => i + 1));
  expect(sql).toContain('visible_to(r.id, $');
  expect(sql).toContain('r.account_id = $1 AND r.object_type_id = $2');
  expect(sql).toContain('r.deleted_at IS NULL AND r.delete_requested_at IS NULL');
  expect(params[0]).toBe(4);
  return [sql, params];
}

beforeEach(() => {
  hidden.clear();
  query.mockReset().mockImplementation(async (sql: string, params: unknown[]) => {
    if (sql.includes('WITH matching AS')) {
      const tasks = params[1] === 8;
      const conversion = sql.includes('r.created_at >= $3');
      const items = [{ id: 21, data: {} }];
      return { rows: [{ items, total: tasks ? 41 : conversion ? 4 : 27, sum: 7500, won: 3, lost: 1 }] };
    }
    if (sql.includes('AS "withAmount"')) return { rows: [{ sum: 7500, open: 27, withAmount: 26 }] };
    if (sql.includes('AS lost')) return { rows: [{ won: 3, lost: 1 }] };
    if (sql.includes('AS n')) return { rows: [{ n: 41 }] };
    return { rows: [] };
  });
});

describe('Переходы к записям «Обзора»', () => {
  it('итог пайплайна равен плитке на любой странице, ограничение периода не добавляется', async () => {
    const data = await getOverview(viewer, opts);
    const page = await getOverviewRecords(viewer, { ...filter, kind: 'pipeline', page: 2 });
    expect(page.sum).toBe(data.kpis.find((item) => item.key === 'pipeline')?.value);
    expect(page).toMatchObject({ total: 27, sum: 7500 });
    expect(page.rows).toHaveLength(1);
    const [sql, params] = lastQuery();
    expect(sql).toContain('r.created_at < $3');
    expect(sql).not.toContain('r.created_at >=');
    expect(sql).toContain('r.team_id = $5');
    expect(params).toEqual([4, 9, opts.now!.toISOString(), 31, 12, 25, 25]);
  });

  it('проверяет активность и исход для стадии на дату среза, оставляя прежнее правило для задач', async () => {
    await getOverview(viewer, opts);
    const pipelines = query.mock.calls.filter(([sql]) => sql.includes('AS "withAmount"'));
    expect(pipelines).toHaveLength(2);
    for (const [sql] of pipelines) {
      expect(sql).toContain('s.active IS TRUE AND COALESCE(s.outcome');
      expect(sql).toContain("s.key IN ('won', 'lost') THEN s.key END) IS NULL");
      expect(sql).toContain("dl.kind = 'duplicate'");
    }
    const previous = pipelines.find(([sql]) => sql.includes('amt_t.amount_text'))![0];
    expect(previous).toContain('fs.active IS TRUE AND COALESCE(fs.outcome');
    expect(previous).toContain("fs.key IN ('won', 'lost') THEN fs.key END) IS NULL");
    expect(previous).toContain("sa.type = 'status_change' AND sa.created_at >= $3");
    expect(previous).toContain('ORDER BY sa.created_at, sa.id');
    expect(previous).toContain('fs.id IS NULL');
    const tasks = query.mock.calls.filter(([, params]) => params[1] === 8);
    expect(tasks.length).toBeGreaterThan(0);
    for (const [sql] of tasks) {
      expect(sql).toContain('COALESCE(fs.active, true)');
      expect(sql).not.toContain('s.outcome');
    }
  });

  it.each(['pipeline', 'stage', 'myDeals', 'topDeals'] as const)(
    'список %s исключает дубли, неактивные стадии и активные стадии с исходом',
    async (kind) => {
      await getOverviewRecords(viewer, { ...filter, kind });
      const [sql] = lastQuery();
      expect(sql).toContain('s.active IS TRUE AND COALESCE(s.outcome');
      expect(sql).toContain("s.key IN ('won', 'lost') THEN s.key END) IS NULL");
      expect(sql).toContain("dl.kind = 'duplicate'");
    },
  );

  it('выбирает закрытые сделки по дате создания в поясе пользователя, конверсия равна плитке', async () => {
    const data = await getOverview(viewer, opts);
    const page = await getOverviewRecords(viewer, { ...filter, kind: 'conversion' });
    expect(page.conversion?.percent).toBe(data.kpis.find((item) => item.key === 'conversion')?.value);
    expect(page.conversion).toEqual({ won: 3, lost: 1, percent: 75 });
    const [sql, params] = lastQuery();
    expect(sql).toContain("s.key END) IN ('won', 'lost')");
    expect(sql).toContain("dl.kind = 'duplicate'");
    expect(sql).not.toContain('s.active');
    expect(sql).toContain('r.created_at >= $3 AND r.created_at < $4');
    expect(params).toEqual([4, 9, '2026-12-04T15:00:00.000Z', '2026-12-11T15:00:00.000Z', 31, 12, 25, 0]);
  });

  it('«Мой день» показывает полные итоги и неизменно выбирает мои задачи с теми же границами', async () => {
    const data = await getOverview(viewer, opts);
    expect(data.myDay.totals).toEqual({ todayTasks: 41, overdueTasks: 41, myDeals: 27 });
    expect(data.myDay.todayTasks).toHaveLength(1);
    expect(data.myDay.totals.overdueTasks).toBe(data.kpis.find((item) => item.key === 'overdue')?.value);
    const page = await getOverviewRecords(viewer, {
      ...filter, kind: 'todayTasks', taskScope: 'user', taskUserId: 52,
    });
    expect(page.total).toBe(data.myDay.totals.todayTasks);
    const [sql, params] = lastQuery();
    expect(sql).toContain("task_executor.role = 'assignee'");
    expect(sql).toContain('r.due_at >= $4 AND r.due_at < $5');
    expect(params.slice(3, 5)).toEqual(['2026-12-10T15:00:00.000Z', '2026-12-11T15:00:00.000Z']);
    expect(params).toContain(12);
    expect(params).not.toContain(52);
    await getOverviewRecords(viewer, { ...filter, kind: 'overdueTasks' });
    expect(lastQuery()[0]).toContain('r.due_at < $4');
    await getOverviewRecords(viewer, { ...filter, kind: 'myDeals' });
    const [dealsSql, dealsParams] = lastQuery();
    expect(dealsSql).toContain('r.author_id =');
    expect(dealsSql).toContain('r.team_id = $6');
    expect(dealsParams.slice(3, 6)).toEqual([viewer.userId, viewer.userId, opts.teamId]);
    await getOverviewRecords(viewer, { ...filter, kind: 'myDeals', teamId: undefined });
    expect(lastQuery()[0]).toContain('r.author_id =');
    expect(lastQuery()[0]).not.toContain('r.team_id');
  });

  it.each([
    ['mine', 12, 'r.author_id ='],
    ['team', 12, 'r.team_id ='],
    ['team', undefined, 'team_members WHERE user_id ='],
    ['all', 12, 'visible_to(r.id, $'],
  ] as const)('стадия и воронка используют один срез %s с командой %s', async (scope, teamId, fragment) => {
    await getFunnel('deal', viewer, { overviewScope: scope, teamId });
    const aggregate = query.mock.calls[0]![0];
    const stage = 'Новая / A&B';
    await getOverviewRecords(viewer, { ...filter, kind: 'stage', stage, scope, teamId });
    const [sql, params] = lastQuery();
    for (const statement of [sql, aggregate]) {
      expect(statement).toContain(fragment);
      expect(statement).not.toContain('r.created_at >=');
      if (scope === 'all') expect(statement).not.toContain('r.team_id');
    }
    expect(sql).not.toContain(stage);
    expect(sql).toContain('s.status_set_id = $3');
    expect(sql).toContain('AND s.key = $');
    expect(params).toContain(stage);
  });

  it.each([
    { kind: 'stage', sum: null, expected: null },
    { kind: 'stage', sum: 0, expected: 0 },
    { kind: 'pipeline', sum: null, expected: 0 },
  ] as const)('незаполненная и нулевая суммы в $kind при sum=$sum', async ({ kind, sum, expected }) => {
    query.mockResolvedValueOnce({ rows: [{ items: [], total: 40, sum }] });
    const data = await getOverviewRecords(viewer, { ...filter, kind });
    expect(data.sum).toBe(expected);
    expect(lastQuery()[0]).toContain('SUM(amount)::float AS sum');
  });

  it.each([
    { secondLost: 0, conversion: 0.75, lostSum: 50 },
    { secondLost: 2, conversion: 0.5, lostSum: 150 },
  ])('воронка учитывает все стадии с одинаковым исходом, конверсия $conversion', async ({ secondLost, conversion, lostSum }) => {
    query.mockResolvedValueOnce({ rows: [
      { active: true, outcome: null, count: 8, sum: 1200 },
      { active: false, outcome: 'won', count: 1, sum: 100 },
      { active: false, outcome: 'lost', count: 1, sum: 50 },
      { active: false, outcome: 'won', count: 2, sum: 500 },
      { active: false, outcome: 'lost', count: secondLost, sum: 50 * secondLost },
    ] });
    const funnel = await getFunnel('deal', viewer, { overviewScope: 'mine' });
    expect(funnel).toMatchObject({ conversion, wonSum: 600, lostSum, pipelineSum: 1200 });
  });

  it('скрытая сумма недоступна напрямую, в воронке и в списке личных сделок', async () => {
    hidden.add('amount');
    await expect(getOverviewRecords(viewer, { ...filter, kind: 'pipeline' })).rejects.toMatchObject({ status: 403 });
    expect(query).not.toHaveBeenCalled();
    for (const kind of ['stage', 'myDeals', 'conversion'] as const) {
      expect(await getOverviewRecords(viewer, { ...filter, kind })).not.toHaveProperty('sum');
      expect(lastQuery()[0]).not.toContain("data->>'amount'");
    }
  });

  it('продавец в топе и в списке определяется по первому исполнителю и дате создания выигранной сделки', async () => {
    await getOverview(viewer, opts);
    const top = query.mock.calls.find(([sql]) => sql.includes('AS "wonSum"'))!;
    await getOverviewRecords(viewer, { ...filter, kind: 'wonDeals', ownerId: 55 });
    const [sql, params] = lastQuery();
    for (const statement of [top[0], sql]) {
      expect(statement).toContain("ra.role = 'assignee' ORDER BY ra.assigned_seq ASC, ra.user_id ASC LIMIT 1");
      expect(statement).toContain("s.key END) = 'won'");
      expect(statement).toContain("dl.kind = 'duplicate'");
      expect(statement).toContain('r.created_at >= $3 AND r.created_at < $4');
      expect(statement).toContain('r.team_id =');
    }
    expect(params.slice(0, -3)).toEqual(top[1]);
    expect(params.slice(-3)).toEqual([55, 25, 0]);
  });

  it('группы без пользователя различаются по имени из Planfix, «Все» открывает общий список', async () => {
    const ownerName = 'Зоя · Planfix';
    await getOverviewRecords(viewer, { ...filter, kind: 'wonDeals', ownerName });
    const [sql, params] = lastQuery();
    expect(sql).toContain('AND own_u.owner_id IS NULL AND COALESCE');
    expect(sql).not.toContain(ownerName);
    expect(params).toContain(ownerName);
    await getOverviewRecords(viewer, { ...filter, kind: 'wonDeals' });
    expect(lastQuery()[0]).not.toContain('AND own_u.owner_id IS NULL AND COALESCE');
  });

  it('«Крупнейшие» сортирует открытые сделки по сумме без ограничения периодом', async () => {
    await getOverviewRecords(viewer, { ...filter, kind: 'topDeals' });
    const [sql] = lastQuery();
    expect(sql).toContain('r.created_at < $3');
    expect(sql).not.toContain('r.created_at >=');
    expect(sql).toContain('ORDER BY r.amount DESC NULLS LAST, r.id DESC');
  });

  it('при запрете на сумму ни один денежный топ нельзя запросить напрямую', async () => {
    hidden.add('amount');
    for (const kind of ['wonDeals', 'topDeals'] as const) {
      await expect(getOverviewRecords(viewer, { ...filter, kind })).rejects.toMatchObject({ status: 403 });
    }
    expect(query).not.toHaveBeenCalled();
  });

  it('список дедлайнов сохраняет семидневное окно, срез исполнителя и доступ к остальным типам', async () => {
    const config = { ...filter, taskScope: 'all' as const };
    await getOverview(viewer, config);
    const preview = query.mock.calls.find(([sql]) => sql.includes('AS "objectTypeKey"'))!;
    await getOverviewRecords(viewer, { ...config, kind: 'deadlines', page: 2 });
    const [sql, params] = query.mock.calls.at(-1)!;
    for (const statement of [preview[0], sql]) {
      expect(statement).toContain('r.due_at >= $2 AND r.due_at < $3');
      expect(statement).toContain('visible_to(r.id, $');
      expect(statement).toContain('s.active = true');
      expect(statement).toContain("ot.key <> 'deal'");
      expect(statement).toContain('s.active IS TRUE AND COALESCE(s.outcome');
      expect(statement).toContain("dl.kind = 'duplicate'");
      expect(statement).not.toContain('task_executor');
      expect(statement).toContain('r.team_id =');
    }
    expect(params.slice(0, -2)).toEqual(preview[1]);
    expect(params.slice(1, 3)).toEqual([opts.now!.toISOString(), '2026-12-17T18:00:00.000Z']);
    expect(params.slice(-2)).toEqual([25, 25]);
  });

  it('при отсутствии закрытых сделок процент не определён', async () => {
    query.mockResolvedValueOnce({ rows: [{ items: null, total: 0, won: 0, lost: 0 }] });
    const data = await getOverviewRecords(viewer, { ...filter, kind: 'conversion' });
    expect(data).toEqual({ rows: [], total: 0, conversion: { won: 0, lost: 0, percent: null } });
  });
});
