// #252, #7. Настоящие маршруты и Filter DSL, без подключения к БД.
import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordsRouter } from '../routes/records-routes.js';
import { DEAL_OUTCOME_SQL } from '../deal-stage.js';
import { NOT_DUPLICATE_SQL } from '../record-open.js';
import { getFunnel, type Funnel } from './funnel.js';

const { query, can, hidden, fields, actor } = vi.hoisted(() => ({
  query: vi.fn(), can: vi.fn(), hidden: new Set<string>(),
  fields: [] as { key: string; name: string }[], actor: vi.fn(),
}));
vi.mock('../db.js', async (original) => ({
  ...await original<typeof import('../db.js')>(), pool: { query },
}));
vi.mock('../metamodel.js', async (original) => ({
  ...await original<typeof import('../metamodel.js')>(), accountId: async () => 4,
  getObjectTypeByKey: async (key: string) => key === 'missing' ? null : { id: 8, key, fields, status_set_id: 17 },
}));
vi.mock('../permissions.js', async (original) => {
  const actual = await original<typeof import('../permissions.js')>();
  return {
    ...actual, can, hiddenFieldKeys: async () => hidden,
    assertFieldsViewable: async (_id: number, _role: string, keys: string[]) => actual.assertNoHiddenFields(keys, hidden),
  };
});
vi.mock('../dev/project-access.js', async (original) => ({
  ...await original<typeof import('../dev/project-access.js')>(), readScopeOf: async () => ({ hiddenIds: [15] }),
}));
vi.mock('./scope.js', async (original) => ({
  ...await original<typeof import('./scope.js')>(),
  withRecordActor: (userId: number, run: () => Promise<unknown>) => { actor(userId); return run(); },
  recordReadScopeSql: (viewer: { userId: number }, params: unknown[], scope?: { hiddenIds: number[] }) =>
    `AND visible_to(r.id, $${params.push(viewer.userId)})`
      + (scope ? ` AND r.id <> ALL($${params.push(scope.hiddenIds)})` : ''),
}));

const viewer = { userId: 31, role: 'member' as const, isStaff: true };
let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { sessionId: 1, name: 'Тест', accountId: 4, login: 'test', ...viewer };
    next();
  });
  app.use('/api', recordsRouter);
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    res.status(error instanceof ZodError ? 400 : error.status ?? 500).json({ error: error.message });
  };
  app.use(errors);
  await new Promise<void>((ready) => { server = app.listen(0, '127.0.0.1', ready); });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Нет тестового порта');
  base = `http://127.0.0.1:${addr.port}/api/records/funnel`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function post(body: object) {
  return fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.clearAllMocks();
  can.mockResolvedValue(true);
  hidden.clear();
  fields.length = 0;
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('AS "statusKey"')) return { rows: [
      { statusKey: 'work', active: true, count: 405, sum: '800', withAmount: 3, forecast: '120', withoutProbability: 1 },
      { statusKey: 'quiet', active: false, count: 3, sum: '100', forecast: null, withoutProbability: 3 },
      { statusKey: 'client', active: true, outcome: 'won', count: 1, sum: '80', forecast: '0', withoutProbability: 0 },
      { statusKey: 'lost', active: false, outcome: 'lost', count: 1, sum: '20', forecast: null, withoutProbability: 1 },
    ] };
    return { rows: [] };
  });
});

describe('POST /api/records/funnel', () => {
  it('применяет срез, видимость и исключения ко всем разрезам без пагинации карточек', async () => {
    const filter = { logic: 'AND', items: [
      { field: 'teamId', op: 'eq', value: 42 },
      { field: 'statusKey', op: 'eq', value: 'work' },
      { field: 'data.region', op: 'eq', value: 'Север' },
    ] };
    const response = await post({ objectTypeKey: 'deal', filter, sort: [], page: 6, limit: 1, withTotal: false });
    expect(response.status).toBe(200);
    const funnel = await response.json() as Funnel;
    expect(funnel.total).toEqual({ count: 410, sum: 1000 });
    expect(funnel).toMatchObject({ pipelineSum: 800, wonSum: 80, lostSum: 20, conversion: 0.5 });
    expect(actor).toHaveBeenCalledWith(31);
    expect(can).toHaveBeenCalledWith(8, 'member', 'view');
    expect(query).toHaveBeenCalledTimes(3);
    for (const [sql, params] of query.mock.calls) {
      expect(sql).toContain('visible_to(r.id, $3)');
      expect(sql).toContain('r.id <> ALL($4)');
      expect(sql).toContain('r.team_id = $5');
      expect(sql).toContain('LEFT JOIN statuses s ON s.id = r.status_id');
      expect(sql).toContain('s.key = $6');
      expect(sql).toContain("r.data->>'region' = $7");
      expect(sql).not.toContain('Север');
      expect(params.slice(0, 7)).toEqual([4, 8, 31, [15], 42, 'work', 'Север']);
      expect(sql).toContain('r.deleted_at IS NULL');
      expect(sql).toContain('r.delete_requested_at IS NULL');
      expect(sql).toContain(NOT_DUPLICATE_SQL);
      expect(sql).not.toMatch(/OFFSET|LIMIT (?:10\b|\$)/);
      const used = [...new Set([...String(sql).matchAll(/\$(\d+)/g)].map((hit) => Number(hit[1])))];
      expect(used.sort((a, b) => a - b)).toEqual(params.map((_: unknown, i: number) => i + 1));
    }
  });

  it('сохраняет известный ноль и отсутствие прогноза для рабочих этапов', async () => {
    query.mockResolvedValueOnce({ rows: [
      { statusKey: 'one', active: true, count: 1, sum: '10', forecast: '0', withoutProbability: 0 },
      { statusKey: 'two', active: true, count: 1, sum: '20', forecast: null, withoutProbability: 1 },
    ] });
    const data = await getFunnel('deal', viewer, { search: {} });
    expect(data?.byStatus[0]?.forecast).toBe(0);
    expect(data?.byStatus[1]?.forecast).toBeNull();
  });

  it('возвращает прогноз по локализованной вероятности только для рабочих этапов', async () => {
    fields.push({ key: 'win_chance', name: 'Вероятность, %' });
    const data = await getFunnel('deal', viewer, { search: {} });
    expect(data?.byStatus[0]).toMatchObject({ active: true, forecast: 120, withoutProbability: 1 });
    for (const stage of data!.byStatus.slice(1)) {
      expect(stage).not.toHaveProperty('forecast');
      expect(stage).not.toHaveProperty('withoutProbability');
    }
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain(DEAL_OUTCOME_SQL);
    expect(sql).toContain('s.active IS TRUE AS active');
    expect(params).toContain('win_chance');
    expect(sql).not.toContain('win_chance');
    expect(sql).toContain('SUM(v.amount * v.probability / 100) FILTER (WHERE v.probability BETWEEN 0 AND 100)');
    expect(sql).toContain('v.amount > 0 AND (v.probability IS NULL OR v.probability NOT BETWEEN 0 AND 100)');
  });

  it.each(['amount', 'win_chance'])('не вычисляет прогноз при скрытом поле %s', async (key) => {
    fields.push({ key: 'win_chance', name: 'Вероятность' });
    hidden.add(key);
    hidden.add('source');
    const data = await getFunnel('deal', viewer, { search: {} });
    expect(data?.bySource).toEqual([]);
    expect(data?.byStatus[0]).not.toHaveProperty('forecast');
    expect(data?.byStatus[0]).not.toHaveProperty('withoutProbability');
    expect(query).toHaveBeenCalledTimes(2);
    for (const [sql, params] of query.mock.calls) {
      expect(sql).not.toMatch(/probability|forecast|->>'source'/i);
      expect(params).not.toContain('win_chance');
      if (key === 'amount') expect(sql).not.toContain("->>'amount'");
    }
  });

  it('скрытое поле в фильтре даёт 403, недоступный тип — пустой результат', async () => {
    hidden.add('amount');
    const filter = { logic: 'AND', items: [{ field: 'data.amount', op: 'gt', value: 1 }] };
    expect((await post({ objectTypeKey: 'deal', filter })).status).toBe(403);
    can.mockResolvedValue(false);
    const response = await post({ objectTypeKey: 'deal' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ byStatus: [], byOwner: [], bySource: [], total: { count: 0, sum: 0 } });
    expect(query).not.toHaveBeenCalled();
  });

  it('требует ключ типа и сохраняет строгую схему поиска', async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ objectTypeKey: '  ' })).status).toBe(400);
    expect((await post({ objectTypeKey: 'deal', teamId: 8 })).status).toBe(400);
    expect((await post({ objectTypeKey: 'missing' })).status).toBe(404);
    expect(query).not.toHaveBeenCalled();
  });

  it('GET сохраняет team, десятку ответственных и запасной ключ probability', async () => {
    const response = await fetch(base + '?type=deal&team=12');
    expect(response.status).toBe(200);
    expect(query.mock.calls[0]![1]).toContain('probability');
    expect(query.mock.calls[2]![0]).toContain('LIMIT 10');
    for (const [sql, params] of query.mock.calls) {
      expect(sql).toContain('r.team_id=$4');
      expect(params[3]).toBe(12);
      expect(sql).toContain(NOT_DUPLICATE_SQL);
    }
  });

  it('не применяет признаки сделки к другим типам', async () => {
    const data = await getFunnel('contract', viewer);
    expect(data?.byStatus[1]).not.toHaveProperty('active');
    expect(data?.byStatus[0]).not.toHaveProperty('forecast');
    expect(data?.pipelineSum).toBe(900);
    expect(query.mock.calls[0]![0]).not.toContain(NOT_DUPLICATE_SQL);
  });
});
