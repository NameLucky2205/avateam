import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

const poolQuery = vi.hoisted(() => vi.fn());

vi.mock('./db.js', () => ({
  pool: { query: poolQuery },
  runWithAccount: <T>(_acc: number, fn: () => T): T => fn(),
}));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('./permission-context.js', () => ({
  hasPermissionRole: () => false,
  runWithActorPermissions: async <T>(_uid: number, fn: () => T): Promise<T> => fn(),
}));

import { createTeam, deleteTeam, listMembers, removeMember, renameTeam } from './teams.js';
import { teamsRouter } from './teams-routes.js';

describe('teams (#652): валидация и обработка конфликта названий (409 вместо 500)', () => {
  beforeEach(() => {
    poolQuery.mockReset();
  });

  it('createTeam возвращает 409 при совпадении названия (в том числе без учёта регистра и кириллицы под LC_CTYPE=C)', async () => {
    poolQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 });
    await expect(createTeam('Продажи')).rejects.toMatchObject({
      status: 409,
      message: 'Команда с таким названием уже существует',
    });
    const dupSql = String(poolQuery.mock.calls[0]?.[0]);
    expect(dupSql).toContain("translate(lower(name), 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ', 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя')");
    expect(dupSql).toContain("translate(lower($2), 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ', 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя')");
  });

  it('createTeam перехватывает PostgreSQL 23505 (гонка) и возвращает 409', async () => {
    poolQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockRejectedValueOnce(Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }));
    await expect(createTeam('QA-TEST')).rejects.toMatchObject({
      status: 409,
      message: 'Команда с таким названием уже существует',
    });
  });

  it('renameTeam перехватывает дубликат и PostgreSQL 23505, возвращая 409', async () => {
    poolQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 });
    await expect(renameTeam(5, 'QA-TEST')).rejects.toMatchObject({
      status: 409,
      message: 'Команда с таким названием уже существует',
    });

    poolQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505' }));
    await expect(renameTeam(5, 'QA-TEST')).rejects.toMatchObject({
      status: 409,
      message: 'Команда с таким названием уже существует',
    });
  });

  it('renameTeam возвращает 404, если команда не найдена в аккаунте, и допускает смену регистра своей команды', async () => {
    poolQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(renameTeam(999, 'Новая')).rejects.toMatchObject({ status: 404 });

    poolQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: 5 }], rowCount: 1 });
    await expect(renameTeam(5, 'QA-TEST')).resolves.toBeUndefined();
    expect(poolQuery).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('AND id<>$3'),
      [1, 'QA-TEST', 5],
    );
    expect(String(poolQuery.mock.calls[2]?.[0])).toContain(
      "translate(lower(name), 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ', 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя')",
    );
  });

  it('listMembers, deleteTeam и removeMember включают явный фильтр account_id (L4)', async () => {
    poolQuery.mockResolvedValueOnce({ rows: [{ id: 10, name: 'Иван Иванов' }] });
    await listMembers(5);
    expect(String(poolQuery.mock.calls[0]?.[0])).toContain('t.account_id=$2 AND u.account_id=$2');
    expect(poolQuery.mock.calls[0]?.[1]).toEqual([5, 1]);

    poolQuery.mockReset();
    poolQuery
      .mockResolvedValueOnce({ rows: [{ is_default: false }] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 });
    await deleteTeam(5);
    expect(String(poolQuery.mock.calls[1]?.[0])).toContain('r.account_id = $1');
    expect(poolQuery.mock.calls[2]).toEqual(['DELETE FROM teams WHERE id=$1 AND account_id=$2', [5, 1]]);

    poolQuery.mockReset();
    poolQuery.mockResolvedValueOnce({ rowCount: 1 });
    await removeMember(5, 10);
    expect(String(poolQuery.mock.calls[0]?.[0])).toContain('SELECT id FROM teams WHERE account_id=$3');
    expect(String(poolQuery.mock.calls[0]?.[0])).toContain('SELECT id FROM users WHERE account_id=$3');
    expect(poolQuery.mock.calls[0]?.[1]).toEqual([5, 10, 1]);
  });

  describe('HTTP-маршруты /api/teams', () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { userId: 1, accountId: 1, role: 'admin', login: 'admin', isStaff: true } as never;
      next();
    });
    app.use('/api', teamsRouter);
    app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
      res.status(status).json({ error: err instanceof Error ? err.message : 'err' });
    });

    let server: Server;
    let base = '';

    beforeAll(async () => {
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
          resolve();
        });
      });
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('POST /api/teams и PATCH /api/teams/:id возвращают 409 при занятом названии и 400 при невалидном id', async () => {
      poolQuery
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }));
      const postRes = await fetch(`${base}/api/teams`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'QA-TEST' }),
      });
      expect(postRes.status).toBe(409);
      expect(await postRes.json()).toEqual({ error: 'Команда с таким названием уже существует' });

      poolQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 });
      const patchDupRes = await fetch(`${base}/api/teams/2`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'QA-TEST' }),
      });
      expect(patchDupRes.status).toBe(409);

      const badIdRes = await fetch(`${base}/api/teams/not-a-number`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Valid' }),
      });
      expect(badIdRes.status).toBe(400);
    });
  });
});
