import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

const mocks = vi.hoisted(() => ({
  getRecord: vi.fn(),
  isRecordAuditor: vi.fn(),
  assertMayChangeTask: vi.fn(),
  assertMayHandleTicket: vi.fn(),
  can: vi.fn(),
  recordObjectTypeKey: vi.fn(),
  listEntriesForRecord: vi.fn(),
  getSummariesForRecord: vi.fn(),
  addEntry: vi.fn(),
  updateEntry: vi.fn(),
  deleteEntry: vi.fn(),
}));

vi.mock('../records.js', () => ({
  getRecord: mocks.getRecord,
  isRecordAuditor: mocks.isRecordAuditor,
  assertMayChangeTask: mocks.assertMayChangeTask,
}));

vi.mock('../helpdesk/rights.js', () => ({
  assertMayHandleTicket: mocks.assertMayHandleTicket,
}));

vi.mock('../permissions.js', () => ({
  can: mocks.can,
}));

vi.mock('../routes/shared.js', () => ({
  recordObjectTypeKey: mocks.recordObjectTypeKey,
}));

vi.mock('./model.js', () => ({
  listDataTags: vi.fn(async () => []),
  createDataTag: vi.fn(),
  updateDataTag: vi.fn(),
  deleteDataTag: vi.fn(),
  listEntriesForRecord: mocks.listEntriesForRecord,
  getSummariesForRecord: mocks.getSummariesForRecord,
  addEntry: mocks.addEntry,
  updateEntry: mocks.updateEntry,
  deleteEntry: mocks.deleteEntry,
}));

import { dataTagsRouter } from './routes.js';

describe('dataTagsRouter (#504): RBAC на мутации строк меток данных и canEdit на GET', () => {
  let currentAuth = { userId: 10, accountId: 1, role: 'member' as 'owner' | 'admin' | 'member', isStaff: true, login: 'm' };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = currentAuth as never;
    next();
  });
  app.use('/api', dataTagsRouter);
  app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message });
  });

  let server: Server;
  let base = '';

  beforeAll(async () => {
    await new Promise<void>((resolvePromise) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
        resolvePromise();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    currentAuth = { userId: 10, accountId: 1, role: 'member', isStaff: true, login: 'm' };
    mocks.getRecord.mockResolvedValue({ id: 55, objectTypeKey: 'task' });
    mocks.isRecordAuditor.mockResolvedValue(false);
    mocks.can.mockResolvedValue(true);
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.assertMayHandleTicket.mockResolvedValue(undefined);
    mocks.listEntriesForRecord.mockResolvedValue([]);
    mocks.getSummariesForRecord.mockResolvedValue({});
    mocks.addEntry.mockResolvedValue({ id: 1, dataTagId: 2, recordId: 55, actionId: 9, values: {}, createdBy: 10, createdAt: '', updatedAt: '' });
    mocks.updateEntry.mockResolvedValue({ id: 1, dataTagId: 2, recordId: 55, actionId: 9, values: { a: 1 }, createdBy: 10, createdAt: '', updatedAt: '' });
    mocks.deleteEntry.mockResolvedValue(undefined);
  });

  async function runAllMutations() {
    const post = await fetch(`${base}/api/records/55/data-tags`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dataTagId: 2, values: { amount: 10 } }),
    });
    const put = await fetch(`${base}/api/records/55/data-tags/1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values: { amount: 20 } }),
    });
    const del = await fetch(`${base}/api/records/55/data-tags/1`, { method: 'DELETE' });
    return [post.status, put.status, del.status];
  }

  it('запрещает POST/PUT/DELETE (403) наблюдателю-аудитору даже с ролью admin и отдаёт canEdit=false на GET', async () => {
    currentAuth = { userId: 1, accountId: 1, role: 'admin', isStaff: true, login: 'adm' };
    mocks.isRecordAuditor.mockResolvedValue(true);

    expect(await runAllMutations()).toEqual([403, 403, 403]);
    expect(mocks.addEntry).not.toHaveBeenCalled();
    expect(mocks.updateEntry).not.toHaveBeenCalled();
    expect(mocks.deleteEntry).not.toHaveBeenCalled();

    const getRes = await fetch(`${base}/api/records/55/data-tags`);
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toMatchObject({ canEdit: false });
  });

  it('запрещает POST/PUT/DELETE (403), если can(typeKey, role, "edit") === false (например read-only viewer)', async () => {
    mocks.can.mockResolvedValue(false);

    expect(await runAllMutations()).toEqual([403, 403, 403]);
    expect(mocks.can).toHaveBeenCalledWith('task', 'member', 'edit');

    const getRes = await fetch(`${base}/api/records/55/data-tags`);
    expect(await getRes.json()).toMatchObject({ canEdit: false });
  });

  it('запрещает POST/PUT/DELETE (403) внешнему клиенту (isStaff === false)', async () => {
    currentAuth = { userId: 99, accountId: 1, role: 'member', isStaff: false, login: 'client' };

    expect(await runAllMutations()).toEqual([403, 403, 403]);
    const getRes = await fetch(`${base}/api/records/55/data-tags`);
    expect(await getRes.json()).toMatchObject({ canEdit: false });
  });

  it('запрещает POST/PUT/DELETE (403), если assertMayChangeTask отказывает (чужая задача)', async () => {
    mocks.assertMayChangeTask.mockRejectedValue(Object.assign(new Error('Менять задачу могут только её постановщик, исполнитель или администратор'), { status: 403 }));

    expect(await runAllMutations()).toEqual([403, 403, 403]);
    const getRes = await fetch(`${base}/api/records/55/data-tags`);
    expect(await getRes.json()).toMatchObject({ canEdit: false });
  });

  it('запрещает POST/PUT/DELETE (403), если assertMayHandleTicket отказывает (чужое обращение)', async () => {
    mocks.getRecord.mockResolvedValue({ id: 55, objectTypeKey: 'ticket' });
    mocks.assertMayHandleTicket.mockRejectedValue(Object.assign(new Error('Обращение ведёт другой оператор'), { status: 403 }));

    expect(await runAllMutations()).toEqual([403, 403, 403]);
    const getRes = await fetch(`${base}/api/records/55/data-tags`);
    expect(await getRes.json()).toMatchObject({ canEdit: false });
  });

  it('разрешает POST/PUT/DELETE и отдаёт canEdit=true при наличии всех прав', async () => {
    expect(await runAllMutations()).toEqual([201, 200, 200]);
    expect(mocks.addEntry).toHaveBeenCalledTimes(1);
    expect(mocks.updateEntry).toHaveBeenCalledTimes(1);
    expect(mocks.deleteEntry).toHaveBeenCalledTimes(1);

    const getRes = await fetch(`${base}/api/records/55/data-tags`);
    expect(await getRes.json()).toMatchObject({ canEdit: true });
  });

  it('server.ts монтирует dataTagsRouter ПОСЛЕ middleware наблюдателя-аудитора /api/records/:id', () => {
    const serverSrc = readFileSync(resolve(import.meta.dirname, '../server.ts'), 'utf8');
    const auditorGuardIdx = serverSrc.indexOf("app.use('/api/records/:id'");
    const dataTagsMountIdx = serverSrc.indexOf("app.use('/api', dataTagsRouter)");
    expect(auditorGuardIdx).toBeGreaterThan(-1);
    expect(dataTagsMountIdx).toBeGreaterThan(auditorGuardIdx);
  });
});
