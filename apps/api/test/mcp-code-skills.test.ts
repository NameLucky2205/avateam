import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { attachSession } from '../src/auth/middleware.js';
import { createSession } from '../src/auth/sessions.js';
import { bypassConnect, bypassQuery, pool, runWithAccount } from '../src/db.js';
import { createCommunityPlugin } from '../src/edition/community.js';
import { setEditionPluginForTest } from '../src/edition/loader.js';
import { runCodeInSandbox } from '../src/mcp/code-sandbox.js';
import {
  createCodeSkill,
  createMcpSkillBridge,
  deleteCodeSkill,
  getCodeSkill,
  listCodeSkills,
  runCodeSkillById,
  updateCodeSkill,
} from '../src/mcp/code-skills.js';
import { mcpSkillsRouter } from '../src/mcp/skills-routes.js';
import type { Viewer } from '../src/records.js';

const SLOW = { timeout: 60_000 };
const mark = `mcp-skills-${Date.now()}`;
const accounts: number[] = [];

let accA: number;
let accB: number;
let ownerAId: number;
let adminAId: number;
let memberAId: number;
let memberA2Id: number;
let clientAId: number;
let ownerBId: number;

let ownerA: Viewer;
let adminA: Viewer;
let memberA: Viewer;
let memberA2: Viewer;
let ownerB: Viewer;

let server: Server;
let baseUrl: string;
const sessions = new Map<number, string>();

async function insertId(sql: string, args: unknown[]): Promise<number> {
  const res = await bypassQuery<{ id: number }>(sql + ' RETURNING id', args);
  return Number(res.rows[0]!.id);
}

async function apiReq(actorId: number, method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const token = sessions.get(actorId);
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(baseUrl + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeAll(async () => {
  for (const suffix of ['a', 'b']) {
    accounts.push(await insertId('INSERT INTO accounts(name) VALUES($1)', [`${mark}-${suffix}`]));
  }
  [accA, accB] = accounts as [number, number];

  const mkUser = (name: string, role: 'owner' | 'admin' | 'member', accId: number, kind: 'staff' | 'client' = 'staff') =>
    insertId(
      'INSERT INTO users(account_id, login, name, role, kind) VALUES($1, $2, $3, $4, $5)',
      [accId, `${mark}-${name}`, name, role, kind],
    );

  ownerAId = await mkUser('ownerA', 'owner', accA);
  adminAId = await mkUser('adminA', 'admin', accA);
  memberAId = await mkUser('memberA', 'member', accA);
  memberA2Id = await mkUser('memberA2', 'member', accA);
  clientAId = await mkUser('clientA', 'member', accA, 'client');
  ownerBId = await mkUser('ownerB', 'owner', accB);

  ownerA = { userId: ownerAId, role: 'owner', isStaff: true };
  adminA = { userId: adminAId, role: 'admin', isStaff: true };
  memberA = { userId: memberAId, role: 'member', isStaff: true };
  memberA2 = { userId: memberA2Id, role: 'member', isStaff: true };
  ownerB = { userId: ownerBId, role: 'owner', isStaff: true };

  for (const [accId, userId] of [
    [accA, ownerAId],
    [accA, adminAId],
    [accA, memberAId],
    [accA, memberA2Id],
    [accA, clientAId],
    [accB, ownerBId],
  ] as const) {
    sessions.set(userId, await createSession(accId, userId));
  }

  const app = express();
  app.use(express.json(), attachSession);
  app.use('/api', mcpSkillsRouter);
  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = err instanceof ZodError ? 400 : (err as { status?: number }).status ?? 500;
    res.status(status).json({ error: err instanceof Error ? err.message : 'Ошибка' });
  };
  app.use(errorHandler);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      baseUrl = `http://127.0.0.1:${port}/api`;
      resolve();
    });
  });
}, SLOW.timeout);

beforeEach(async () => {
  setEditionPluginForTest(null);
  await bypassQuery('DELETE FROM mcp_code_skills WHERE account_id = ANY($1::bigint[])', [accounts]);
  await bypassQuery('DELETE FROM mcp_access_policy WHERE account_id = ANY($1::bigint[])', [accounts]);
  await bypassQuery('DELETE FROM mcp_action_log WHERE account_id = ANY($1::bigint[])', [accounts]);
});

afterAll(async () => {
  setEditionPluginForTest(null);
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (!accounts.length) return;
  await bypassQuery('DELETE FROM mcp_action_log WHERE account_id = ANY($1::bigint[])', [accounts]);
  await bypassQuery('DELETE FROM mcp_code_skills WHERE account_id = ANY($1::bigint[])', [accounts]);
  await bypassQuery('DELETE FROM sessions WHERE account_id = ANY($1::bigint[])', [accounts]);
  await bypassQuery('DELETE FROM users WHERE account_id = ANY($1::bigint[])', [accounts]);
  await bypassQuery('DELETE FROM accounts WHERE id = ANY($1::bigint[])', [accounts]);
}, SLOW.timeout);

describe('0367_mcp_code_skills RLS и изоляция тенантов', () => {
  it('включает ENABLE + FORCE RLS и строго изолирует два аккаунта под ролью avateam_app', SLOW, async () => {
    const c = await bypassConnect();
    try {
      const meta = (await c.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'mcp_code_skills'`,
      )).rows[0];
      expect(meta).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

      await runWithAccount(accA, () =>
        createCodeSkill(accA, ownerA, {
          slug: 'tenant-check',
          title: 'Навык аккаунта A',
          code: 'return { tenant: "A" };',
        }),
      );
      await runWithAccount(accB, () =>
        createCodeSkill(accB, ownerB, {
          slug: 'tenant-check',
          title: 'Навык аккаунта B',
          code: 'return { tenant: "B" };',
        }),
      );

      // Запрос без WHERE account_id под пулом avateam_app обязан видеть только свой аккаунт.
      const rowsA = await runWithAccount(accA, () =>
        pool.query<{ account_id: number; title: string }>('SELECT account_id, title FROM mcp_code_skills'),
      );
      expect(rowsA.rows).toEqual([{ account_id: accA, title: 'Навык аккаунта A' }]);

      const rowsB = await runWithAccount(accB, () =>
        pool.query<{ account_id: number; title: string }>('SELECT account_id, title FROM mcp_code_skills'),
      );
      expect(rowsB.rows).toEqual([{ account_id: accB, title: 'Навык аккаунта B' }]);

      // Прямая попытка под ролью avateam_app записать строку чужого аккаунта блокируется WITH CHECK (42501).
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE avateam_app');
      await c.query("SELECT set_config('app.current_account', $1, true)", [String(accA)]);

      await c.query('SAVEPOINT rls_cross_insert');
      await expect(
        c.query(
          `INSERT INTO mcp_code_skills(account_id, slug, title, code)
           VALUES($1, 'cross-tenant', 'Чужой навык', 'return 1;')`,
          [accB],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO SAVEPOINT rls_cross_insert');

      // Без app.current_account запрос под avateam_app возвращает пусто.
      await c.query("SELECT set_config('app.current_account', '', true)");
      const empty = await c.query('SELECT id FROM mcp_code_skills');
      expect(empty.rows).toEqual([]);
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
  });
});

describe('code-skills CRUD, валидация и выполнение в песочнице', () => {
  it('валидирует синтаксис QuickJS, requiredTools, права на read_write и авторство правок', SLOW, async () => {
    await runWithAccount(accA, async () => {
      // Синтаксическая ошибка JS отклоняется до записи в БД.
      await expect(
        createCodeSkill(accA, ownerA, {
          slug: 'broken-js',
          title: 'Битый код',
          code: 'const a = {{{;',
        }),
      ).rejects.toMatchObject({ status: 400, code: 'skill_syntax_error' });

      // Неизвестный инструмент в requiredTools → 400.
      await expect(
        createCodeSkill(accA, ownerA, {
          slug: 'unknown-tool',
          title: 'Неизвестный инструмент',
          code: 'return 1;',
          requiredTools: ['nonexistent_mcp_tool'],
        }),
      ).rejects.toMatchObject({ status: 400, code: 'skill_unknown_tool' });

      // Write-инструмент в requiredTools при mode=read_only → 400.
      await expect(
        createCodeSkill(accA, ownerA, {
          slug: 'ro-with-write',
          title: 'Несоответствие режима',
          code: 'return 1;',
          mode: 'read_only',
          requiredTools: ['create_record'],
        }),
      ).rejects.toMatchObject({ status: 400, code: 'skill_read_only_tool_mismatch' });

      // Участник без write-инструментов не может создать read_write навык → 403.
      await bypassQuery(
        `INSERT INTO mcp_access_policy(account_id, mode, allowed_tools)
         VALUES($1, 'all', ARRAY['my_tasks', 'list_object_types'])`,
        [accA],
      );
      await expect(
        createCodeSkill(accA, memberA, {
          slug: 'member-write',
          title: 'Запись от участника',
          code: 'return 1;',
          mode: 'read_write',
          requiredTools: ['create_record'],
        }),
      ).rejects.toMatchObject({ status: 403, code: 'skill_write_mode_forbidden' });

      // Участник создаёт read_only навык.
      const created = await createCodeSkill(accA, memberA, {
        slug: 'tasks-count',
        title: 'Счётчик задач',
        description: 'Считает открытые задачи',
        code: "const t = await erp.call('my_tasks', {}); return { n: t.length };",
        mode: 'read_only',
        requiredTools: ['my_tasks'],
      });
      expect(created.canEdit).toBe(true);
      expect(created.runCount).toBe(0);

      // Дубликат slug в том же аккаунте → 409.
      await expect(
        createCodeSkill(accA, ownerA, {
          slug: 'tasks-count',
          title: 'Дубль',
          code: 'return 1;',
        }),
      ).rejects.toMatchObject({ status: 409, code: 'skill_slug_conflict' });

      // canEdit в listCodeSkills: true у автора и админа, false у другого участника.
      const listForMember2 = await listCodeSkills(accA, memberA2);
      expect(listForMember2[0]?.canEdit).toBe(false);
      const listForAdmin = await listCodeSkills(accA, adminA);
      expect(listForAdmin[0]?.canEdit).toBe(true);

      // Другой участник не может править или удалять чужой навык → 403.
      await expect(
        updateCodeSkill(accA, memberA2, created.id, { title: 'Перехват' }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(deleteCodeSkill(accA, memberA2, created.id)).rejects.toMatchObject({ status: 403 });

      // Админ может обновить и перевести в read_write, а затем обратно при несовместимом requiredTools → 400.
      const promoted = await updateCodeSkill(accA, adminA, created.id, {
        mode: 'read_write',
        requiredTools: ['create_record'],
      });
      expect(promoted.mode).toBe('read_write');
      await expect(
        updateCodeSkill(accA, adminA, created.id, { mode: 'read_only' }),
      ).rejects.toMatchObject({ status: 400, code: 'skill_read_only_tool_mismatch' });

      // Автор удаляет свой навык.
      await deleteCodeSkill(accA, memberA, created.id);
      expect(await getCodeSkill(accA, created.id, ownerA)).toBeNull();
    });
  });

  it('блокирует write-инструмент в read_only навыке с 403, проверяет edition и увеличивает run_count при успехе', SLOW, async () => {
    await runWithAccount(accA, async () => {
      const readOnlyEvil = await createCodeSkill(accA, ownerA, {
        slug: 'ro-tries-write',
        title: 'Попытка записи из read_only',
        mode: 'read_only',
        code: "return await erp.call('create_record', { objectTypeKey: 'task', title: 'boom' });",
      });

      const spyCall = vi.fn(async (name: string) => ({ called: name }));

      await expect(
        runCodeSkillById(readOnlyEvil.id, {
          acc: accA,
          viewer: ownerA,
          allowedTools: ['my_tasks', 'create_record'],
          callTool: spyCall,
        }),
      ).rejects.toMatchObject({
        status: 403,
        message: 'Навык в режиме «Только чтение» не может вызывать инструмент записи "create_record"',
      });
      expect(spyCall).not.toHaveBeenCalled();
      expect((await getCodeSkill(accA, readOnlyEvil.id, ownerA))?.runCount).toBe(0);

      // Успешный запуск read_only навыка увеличивает run_count и сохраняет last_run_at.
      const goodSkill = await createCodeSkill(accA, ownerA, {
        slug: 'good-summary',
        title: 'Хорошая сводка',
        mode: 'read_only',
        requiredTools: ['my_tasks'],
        code: `
          const rows = await erp.call('my_tasks', { limit: input.limit || 5 });
          console.log('fetched', rows.length);
          return { total: rows.length, tag: input.tag };
        `,
      });

      // Отсутствие requiredTools в allowedTools → 403.
      await expect(
        runCodeSkillById(goodSkill.id, {
          acc: accA,
          viewer: ownerA,
          allowedTools: ['list_object_types'],
          callTool: spyCall,
        }),
      ).rejects.toMatchObject({ status: 403 });

      // Запрет инструмента через EditionPlugin → 403.
      const baseEdition = createCommunityPlugin();
      setEditionPluginForTest({
        ...baseEdition,
        isMcpToolAllowed: (name) => name !== 'my_tasks' && baseEdition.isMcpToolAllowed(name),
      });
      await expect(
        runCodeSkillById(goodSkill.id, {
          acc: accA,
          viewer: ownerA,
          allowedTools: ['my_tasks'],
          callTool: spyCall,
        }),
      ).rejects.toMatchObject({ status: 403, code: 'edition_capability_required' });
      setEditionPluginForTest(null);

      // Нормальное выполнение.
      const out = await runCodeSkillById(goodSkill.id, {
        acc: accA,
        viewer: ownerA,
        allowedTools: ['my_tasks'],
        input: { limit: 3, tag: 'sprint' },
        callTool: async (name) => {
          expect(name).toBe('my_tasks');
          return [{ id: 1 }, { id: 2 }];
        },
      });
      expect(out.skill).toMatchObject({ id: goodSkill.id, slug: 'good-summary', title: 'Хорошая сводка' });
      expect(out.result).toEqual({ total: 2, tag: 'sprint' });
      expect(out.logs).toEqual(['fetched 2']);
      expect(out.stats.callsCount).toBe(1);

      const reloaded = await getCodeSkill(accA, goodSkill.id, ownerA);
      expect(reloaded?.runCount).toBe(1);
      expect(reloaded?.lastRunAt).not.toBeNull();
    });
  });

  it('поддерживает dryRun для read_write навыков и ограничивает рекурсию навыков depth > 2', SLOW, async () => {
    await runWithAccount(accA, async () => {
      const writeSkill = await createCodeSkill(accA, ownerA, {
        slug: 'write-dry-test',
        title: 'Запись с dryRun',
        mode: 'read_write',
        requiredTools: ['my_tasks', 'create_record'],
        code: `
          const tasks = await erp.call('my_tasks', {});
          const created = await erp.call('create_record', { objectTypeKey: 'task', title: 'Новая' });
          return { existing: tasks.length, created };
        `,
      });

      const realCalls: string[] = [];
      const dryOut = await runCodeSkillById(writeSkill.id, {
        acc: accA,
        viewer: ownerA,
        allowedTools: ['my_tasks', 'create_record'],
        dryRun: true,
        callTool: async (name) => {
          realCalls.push(name);
          return [{ id: 10 }];
        },
      });
      expect(realCalls).toEqual(['my_tasks']);
      expect(dryOut.dryRun).toBe(true);
      expect(dryOut.result).toMatchObject({
        existing: 1,
        created: { dryRun: true, skipped: true, tool: 'create_record' },
      });

      // Цепочка вложенных вызовов через createMcpSkillBridge: depth=1 -> depth=2 работает, depth=3 → 400.
      await createCodeSkill(accA, ownerA, {
        slug: 'leaf-skill',
        title: 'Листовой навык',
        code: 'return { depth: "leaf", v: input.v };',
      });
      await createCodeSkill(accA, ownerA, {
        slug: 'mid-skill',
        title: 'Средний навык',
        code: "const r = await erp.runSkill('leaf-skill', { v: input.v + 1 }); return r.result;",
      });
      await createCodeSkill(accA, ownerA, {
        slug: 'self-recurse',
        title: 'Рекурсивный навык',
        code: "return await erp.runSkill('self-recurse', {});",
      });

      const bridge = createMcpSkillBridge({
        acc: accA,
        viewer: ownerA,
        allowedTools: ['my_tasks'],
        callTool: async () => [],
      });

      // top (0) -> mid-skill (1) -> leaf-skill (2) — разрешено.
      const okNested = await runCodeInSandbox({
        allowedToolNames: ['my_tasks'],
        callTool: async () => [],
        skills: bridge,
        code: "const r = await erp.runSkill('mid-skill', { v: 10 }); return r.result;",
      });
      expect(okNested.result).toEqual({ depth: 'leaf', v: 11 });

      // top (0) -> self-recurse (1) -> (2) -> (3 > 2) → 400.
      await expect(
        runCodeInSandbox({
          allowedToolNames: ['my_tasks'],
          callTool: async () => [],
          skills: bridge,
          code: "return await erp.runSkill('self-recurse', {});",
        }),
      ).rejects.toThrow(/Превышена максимальная глубина вложенного вызова навыков/);

      // Прямой вызов runCodeSkillById с depth > 2 немедленно бросает 400.
      const selfSkill = (await listCodeSkills(accA, ownerA)).find((s) => s.slug === 'self-recurse')!;
      await expect(
        runCodeSkillById(selfSkill.id, {
          acc: accA,
          viewer: ownerA,
          allowedTools: ['my_tasks'],
          callTool: async () => [],
          enableSkillBridge: true,
        }),
      ).rejects.toMatchObject({ status: 400, code: 'skill_recursion_limit' });
    });
  });
});

describe('HTTP-роутер mcpSkillsRouter', () => {
  it('обслуживает CRUD, ручной запуск с mcp_action_log и соблюдает auth/RBAC/read_only', SLOW, async () => {
    // Без авторизации → 401.
    expect((await apiReq(0, 'GET', '/mcp/skills')).status).toBe(401);
    // Внешнему клиенту (не сотруднику) → 403.
    expect((await apiReq(clientAId, 'GET', '/mcp/skills')).status).toBe(403);
    // Рядовому участнику без разрешения в mcp_access_policy → 403 (mcp_access_denied).
    expect((await apiReq(memberAId, 'GET', '/mcp/skills')).status).toBe(403);

    // Включаем политику MCP для сотрудников аккаунта A, чтобы проверить CRUD/RBAC участников.
    await bypassQuery(
      `INSERT INTO mcp_access_policy (account_id, mode) VALUES ($1, 'all')
       ON CONFLICT (account_id) DO UPDATE SET mode = 'all'`,
      [accA],
    );

    // Создание навыка → 201.
    const createRes = await apiReq(memberAId, 'POST', '/mcp/skills', {
      slug: 'types-overview',
      title: 'Типы объектов',
      description: 'Возвращает количество типов объектов',
      mode: 'read_only',
      requiredTools: ['list_object_types'],
      code: `
        const types = await erp.call('list_object_types', {});
        console.log('types count:', types.length);
        return { count: types.length, note: input.note || 'ok' };
      `,
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number; slug: string; canEdit: boolean };
    expect(created).toMatchObject({ slug: 'types-overview', canEdit: true });

    // Список для другого участника показывает canEdit: false, PATCH → 403.
    const listOther = (await (await apiReq(memberA2Id, 'GET', '/mcp/skills')).json()) as Array<{
      id: number;
      canEdit: boolean;
    }>;
    expect(listOther).toHaveLength(1);
    expect(listOther[0]?.canEdit).toBe(false);
    expect(
      (await apiReq(memberA2Id, 'PATCH', `/mcp/skills/${created.id}`, { title: 'Чужая правка' })).status,
    ).toBe(403);

    // Автор обновляет навык → 200.
    const patchRes = await apiReq(memberAId, 'PATCH', `/mcp/skills/${created.id}`, {
      title: 'Обзор типов объектов',
    });
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json()).title).toBe('Обзор типов объектов');

    // Запуск навыка от владельца через реальный MCP-инструмент list_object_types → 200 + run_count + action_log.
    const runRes = await apiReq(ownerAId, 'POST', `/mcp/skills/${created.id}/run`, {
      input: { note: 'hello' },
      dryRun: false,
    });
    expect(runRes.status).toBe(200);
    const runBody = (await runRes.json()) as {
      skill: { id: number; slug: string; title: string };
      result: { count: number; note: string };
      logs: string[];
      stats: { callsCount: number };
    };
    expect(runBody.skill).toMatchObject({ id: created.id, slug: 'types-overview', title: 'Обзор типов объектов' });
    expect(runBody.result).toEqual({ count: 0, note: 'hello' });
    expect(runBody.logs).toEqual(['types count: 0']);
    expect(runBody.stats.callsCount).toBe(1);

    const logRows = await bypassQuery<{ tool_name: string; status: string }>(
      'SELECT tool_name, status FROM mcp_action_log WHERE account_id = $1 ORDER BY id ASC',
      [accA],
    );
    expect(logRows.rows.map((r) => r.tool_name)).toEqual(['list_object_types', 'code_skill_run']);
    expect(logRows.rows.every((r) => r.status === 'ok')).toBe(true);

    // read_only навык, пытающийся вызвать инструмент записи через HTTP /run → 403.
    const roWriteRes = await apiReq(ownerAId, 'POST', '/mcp/skills', {
      slug: 'ro-http-write',
      title: 'Запрещённая запись',
      mode: 'read_only',
      code: "return await erp.call('create_record', { objectTypeKey: 'task', title: 'x' });",
    });
    expect(roWriteRes.status).toBe(201);
    const roWrite = (await roWriteRes.json()) as { id: number };
    const blockedRun = await apiReq(ownerAId, 'POST', `/mcp/skills/${roWrite.id}/run`, {});
    expect(blockedRun.status).toBe(403);
    expect((await blockedRun.json()).error).toContain('Только чтение');

    // Удаление навыка → 200 { ok: true }, повторное → 404.
    const delRes = await apiReq(adminAId, 'DELETE', `/mcp/skills/${created.id}`);
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true });
    expect((await apiReq(adminAId, 'DELETE', `/mcp/skills/${created.id}`)).status).toBe(404);
  });
});
