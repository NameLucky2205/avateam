// Модульные тесты маршрута PUT /api/projects/:id/code (#734): строковый и числовой parentId проверяются одинаково.
import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  assertProjectAccess: vi.fn(),
  rightsOfViewer: vi.fn(),
  saveProjectCode: vi.fn(),
  projectRepoOptions: vi.fn(),
  suggestKeyForProject: vi.fn(),
}));

vi.mock('../dev/project-access.js', async (orig) => ({
  ...await orig<typeof import('../dev/project-access.js')>(),
  assertProjectAccess: mocks.assertProjectAccess,
}));
vi.mock('../records.js', () => ({
  getRecord: vi.fn(),
  assertMayChangeTask: vi.fn(),
  rightsOfViewer: mocks.rightsOfViewer,
}));
vi.mock('../dev/project-code.js', async (orig) => ({
  ...await orig<typeof import('../dev/project-code.js')>(),
  saveProjectCode: mocks.saveProjectCode,
  projectRepoOptions: mocks.projectRepoOptions,
}));
vi.mock('../dev/project-key.js', async (orig) => ({
  ...await orig<typeof import('../dev/project-key.js')>(),
  suggestKeyForProject: mocks.suggestKeyForProject,
}));

const { boardsRouter } = await import('./boards-routes.js');

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { sessionId: 1, accountId: 1, userId: 7, login: 'dev', name: 'Dev', role: 'member', isStaff: true };
    next();
  });
  app.use('/api', boardsRouter);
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
  mocks.rightsOfViewer.mockResolvedValue({ edit: true });
  mocks.projectRepoOptions.mockResolvedValue([]);
  mocks.suggestKeyForProject.mockResolvedValue(null);
  mocks.saveProjectCode.mockResolvedValue({
    kind: null, isProduct: false, taskKey: null, parentId: 20, isProductRoot: false, productGaps: [],
    product: null, summary: '', customer: '', customerRecord: null, logoUrl: null,
    codeMode: null, externalUrl: '', repos: [],
  });
});

async function putCode(projectId: number, body: unknown) {
  const r = await fetch(`${base}/api/projects/${projectId}/code`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}

describe('PUT /api/projects/:id/code (#734)', () => {
  it.each([99, '99', ' 99 '])('отклоняет с 404 закрытый parentId = %j и не вызывает saveProjectCode', async (parentId) => {
    mocks.assertProjectAccess.mockImplementation(async (pid: number) => {
      if (pid === 99) throw Object.assign(new Error('Проект не найден'), { status: 404 });
    });

    const res = await putCode(10, { kind: null, codeMode: null, repoIds: [], parentId });

    expect(res.status).toBe(404);
    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(10, expect.objectContaining({ userId: 7 }));
    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(99, expect.objectContaining({ userId: 7 }));
    expect(mocks.saveProjectCode).not.toHaveBeenCalled();
  });

  it.each([true, [99], 'abc', 0, -5, '042'])('отклоняет с 400 некорректный parentId = %j до saveProjectCode', async (parentId) => {
    mocks.assertProjectAccess.mockResolvedValue(undefined);

    const res = await putCode(10, { kind: null, codeMode: null, repoIds: [], parentId });

    expect(res.status).toBe(400);
    expect(mocks.assertProjectAccess).toHaveBeenCalledTimes(1);
    expect(mocks.saveProjectCode).not.toHaveBeenCalled();
  });

  it('пропускает видимый parentId, переданный строкой, после проверки assertProjectAccess', async () => {
    mocks.assertProjectAccess.mockResolvedValue(undefined);

    const res = await putCode(10, { kind: null, codeMode: null, repoIds: [], parentId: '20' });

    expect(res.status).toBe(200);
    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(20, expect.objectContaining({ userId: 7 }));
    expect(mocks.saveProjectCode).toHaveBeenCalledTimes(1);
  });
});
