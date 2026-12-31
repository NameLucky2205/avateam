// Модульные тесты HTTP-маршрутов /api/dev/workload и /api/dev/forecast/*:
// разбор и ограничения projectIds (query и JSON body) для #675-#678.

import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  getWorkloadForecast: vi.fn(),
  getReleaseForecast: vi.fn(),
  simulateWhatIf: vi.fn(),
  listUserCapacities: vi.fn(),
  upsertUserCapacity: vi.fn(),
  reassignWorkloadTask: vi.fn(),
  readPeopleLoad: vi.fn(),
}));

vi.mock('../dev/forecast-mc.js', () => ({
  MAX_SCOPE_PROJECT_IDS: 200,
  getWorkloadForecast: mocks.getWorkloadForecast,
  getReleaseForecast: mocks.getReleaseForecast,
  simulateWhatIf: mocks.simulateWhatIf,
  listUserCapacities: mocks.listUserCapacities,
  upsertUserCapacity: mocks.upsertUserCapacity,
  reassignWorkloadTask: mocks.reassignWorkloadTask,
}));

vi.mock('../dev/people-load.js', () => ({
  readPeopleLoad: mocks.readPeopleLoad,
}));

const { devForecastRouter } = await import('./dev-forecast-routes.js');

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { sessionId: 1, accountId: 1, userId: 7, login: 'dev', name: 'Dev', role: 'member', isStaff: true };
    next();
  });
  app.use('/api', devForecastRouter);
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(err instanceof ZodError ? 400 : err.status ?? 500).json({ error: err.message });
  };
  app.use(errors);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getWorkloadForecast.mockResolvedValue({ ok: 'workload' });
  mocks.getReleaseForecast.mockResolvedValue({ ok: 'release' });
  mocks.simulateWhatIf.mockResolvedValue({ ok: 'whatif' });
});

describe('dev-forecast-routes: projectIds в workload, release и what-if', () => {
  it('GET /api/dev/workload и /api/dev/forecast/workload передают projectIds (список и «0» для пустого продукта)', async () => {
    const r1 = await fetch(`${base}/api/dev/workload?projectIds=10,20&slice=code`);
    expect(r1.status).toBe(200);
    expect(mocks.getWorkloadForecast).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectIds: [10, 20], report: { slice: 'code', discipline: null } }),
      expect.objectContaining({ userId: 7 }),
    );

    const r2 = await fetch(`${base}/api/dev/forecast/workload?projectIds=0`);
    expect(r2.status).toBe(200);
    expect(mocks.getWorkloadForecast).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectIds: [] }),
      expect.objectContaining({ userId: 7 }),
    );
  });

  it('GET /api/dev/workload отклоняет некорректный или слишком длинный список projectIds с 400', async () => {
    const rBad = await fetch(`${base}/api/dev/workload?projectIds=10,abc`);
    expect(rBad.status).toBe(400);

    const tooMany = Array.from({ length: 201 }, (_, i) => i + 1).join(',');
    const rTooMany = await fetch(`${base}/api/dev/workload?projectIds=${tooMany}`);
    expect(rTooMany.status).toBe(400);
    expect(mocks.getWorkloadForecast).not.toHaveBeenCalled();
  });

  it('GET /api/dev/forecast/release передаёт projectIds и «0»', async () => {
    const r1 = await fetch(`${base}/api/dev/forecast/release?projectIds=10,20&boardId=77`);
    expect(r1.status).toBe(200);
    expect(mocks.getReleaseForecast).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectIds: [10, 20], boardId: 77 }),
      expect.objectContaining({ userId: 7 }),
    );

    const r2 = await fetch(`${base}/api/dev/forecast/release?projectIds=0`);
    expect(r2.status).toBe(200);
    expect(mocks.getReleaseForecast).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectIds: [] }),
      expect.objectContaining({ userId: 7 }),
    );
  });

  it('GET /api/dev/forecast/what-if передаёт projectIds из query', async () => {
    const r1 = await fetch(`${base}/api/dev/forecast/what-if?additionalTasks=3&projectIds=10,20`);
    expect(r1.status).toBe(200);
    expect(mocks.simulateWhatIf).toHaveBeenLastCalledWith(
      expect.objectContaining({ additionalTasks: 3, projectIds: [10, 20] }),
      expect.objectContaining({ userId: 7 }),
    );

    const r2 = await fetch(`${base}/api/dev/forecast/what-if?projectIds=0`);
    expect(r2.status).toBe(200);
    expect(mocks.simulateWhatIf).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectIds: [] }),
      expect.objectContaining({ userId: 7 }),
    );
  });

  it('POST /api/dev/forecast/what-if принимает массив projectIds, пустой массив, null и отклоняет переполнение/нулевые id', async () => {
    const post = (body: unknown) => fetch(`${base}/api/dev/forecast/what-if`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

    expect((await post({ additionalTasks: 2, projectIds: [10, 20] })).status).toBe(200);
    expect(mocks.simulateWhatIf).toHaveBeenLastCalledWith(
      expect.objectContaining({ additionalTasks: 2, projectIds: [10, 20] }),
      expect.objectContaining({ userId: 7 }),
    );

    expect((await post({ additionalTasks: 2, projectIds: [] })).status).toBe(200);
    expect(mocks.simulateWhatIf).toHaveBeenLastCalledWith(
      expect.objectContaining({ additionalTasks: 2, projectIds: [] }),
      expect.objectContaining({ userId: 7 }),
    );

    expect((await post({ additionalTasks: 2, projectIds: null })).status).toBe(200);
    expect(mocks.simulateWhatIf.mock.calls.at(-1)?.[0]).not.toHaveProperty('projectIds');

    expect((await post({ additionalTasks: 2, projectIds: [0] })).status).toBe(400);
    expect((await post({ additionalTasks: 2, projectIds: Array.from({ length: 201 }, (_, i) => i + 1) })).status).toBe(400);
  });
});
