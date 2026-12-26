import { testMemberMcpAccess } from './helpers/mcp-policy.js';
// Сквозная интеграционная проверка MCP на живой PostgreSQL (GitLab #460):
//   1. Позитивный путь от «Разбора» до «Готово» через реальный JSON-RPC MCP-роутер:
//      list_inbox → triage_record (accept) → set_estimate → sprint_assign (active sprint) →
//      place_on_board + set_status (in_progress) → set_status (done)
//      + проверка записи каждого шага в mcp_action_log (и через list_mcp_action_log).
//   2. Негативный RBAC-путь: ограниченный пользователь (member без прав на чужую задачу/доску)
//      пытается выполнить КАЖДЫЙ шаг → отказ 403 на каждом шаге без изменения состояния в БД,
//      плюс отказ 403 при попытке прочитать чужой журнал действий MCP.
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { runWithPermissionRole } from '../src/permission-context.js';
import { createRecord, type Viewer } from '../src/records.js';
import { createBoard } from '../src/dev/boards.js';
import { createBoardSprint, startBoardSprint } from '../src/dev/board-sprints.js';
import { createApiKey } from '../src/mcp/keys.js';
import { mcpRouter } from '../src/mcp/routes.js';
import { findTool } from '../src/mcp/tools.js';
import { getEditionPlugin, loadEditionPlugin } from '../src/edition/loader.js';
import { TEST_DUE_AT } from './task-fixture.js';

const SLOW = { timeout: 60_000 };
const MARK = `MCPE2E${Date.now()}`;

interface RpcReply {
  error?: { code: number; message: string; data?: { code?: string; hint?: string } };
  result?: { structuredContent?: Record<string, unknown> };
}

const LIFECYCLE_TOOLS = [
  'list_inbox',
  'triage_record',
  'set_estimate',
  'sprint_assign',
  'place_on_board',
  'set_status',
  'get_record',
  'list_mcp_action_log',
];

let acc: number;
let adminId: number;
let restrictedId: number;
let adminViewer: Viewer;
let restrictedViewer: Viewer;
let adminKeyId: number;
let adminToken: string;
let restrictedKeyId: number;
let restrictedToken: string;
let projectId: number;
let boardId: number;
let backlogColumnId: number;
let activeColumnId: number;
let sprintId: number;
let agentRunId: number;
let posTaskId: number;
let negTaskId: number;
let inProgressStatusKey: string;
let doneStatusKey: string;
let server: Server;
let baseUrl: string;

async function callMcp(
  token: string,
  name: string,
  args: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): Promise<RpcReply> {
  const res = await fetch(`${baseUrl}/api/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      ...extraHeaders,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${name}-${Date.now()}`,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as RpcReply;
}

beforeAll(async () => {
  await loadEditionPlugin();
  acc = await accountId();

  const mkUser = async (suffix: string, role: 'admin' | 'member'): Promise<number> => {
    const row = (await pool.query<{ id: number | string }>(
      `INSERT INTO users (account_id, login, name, role, kind, status)
       VALUES ($1, $2, $2, $3, 'staff', 'active')
       RETURNING id`,
      [acc, `${MARK}_${suffix}`, role],
    )).rows[0]!;
    return Number(row.id);
  };

  adminId = await mkUser('admin', 'admin');
  restrictedId = await mkUser('restricted', 'member');
  await testMemberMcpAccess(acc, restrictedId, true);
  adminViewer = { userId: adminId, role: 'admin', isStaff: true };
  restrictedViewer = { userId: restrictedId, role: 'member', isStaff: true };

  await pool.query(
    `INSERT INTO team_members (team_id, user_id)
     SELECT t.id, u FROM teams t CROSS JOIN unnest($2::bigint[]) u
      WHERE t.account_id = $1 AND t.is_default
     ON CONFLICT DO NOTHING`,
    [acc, [adminId, restrictedId]],
  );

  // Находим реальные ключи статусов типа task (активный "в работе" и закрытый "готово").
  const statuses = (await pool.query<{ key: string; active: boolean }>(
    `SELECT s.key, s.active
       FROM statuses s
       JOIN object_types ot ON ot.status_set_id = s.status_set_id
      WHERE ot.account_id = $1 AND ot.key = 'task'
      ORDER BY s.position, s.id`,
    [acc],
  )).rows;
  inProgressStatusKey = statuses.find((s) => s.key === 'in_progress')?.key
    ?? statuses.find((s) => s.active && s.key !== 'new')?.key
    ?? 'in_progress';
  doneStatusKey = statuses.find((s) => s.key === 'done')?.key
    ?? statuses.find((s) => !s.active && s.key !== 'cancelled')?.key
    ?? 'done';

  // Синтетический проект (виден всем сотрудникам — restrictedUser видит его, но не владелец и не редактор чужих задач).
  const project = await createRecord(
    { objectTypeKey: 'project', title: `${MARK} Project`, data: {}, assigneeIds: [adminId] },
    adminId,
  );
  projectId = Number(project.id);

  // Постоянная доска с активным спринтом.
  const board = await runWithAccount(acc, () =>
    runWithPermissionRole(adminId, () =>
      createBoard({ name: `${MARK} Board`, kind: 'standard', projectId }, adminId, adminViewer),
    ),
  );
  boardId = Number(board.id);

  const cols = (await pool.query<{ id: number | string; stage: string }>(
    `SELECT id, stage FROM board_columns WHERE board_id = $1 AND account_id = $2 ORDER BY position, id`,
    [boardId, acc],
  )).rows;
  backlogColumnId = Number((cols.find((c) => c.stage === 'backlog') ?? cols[0]!).id);
  activeColumnId = Number((cols.find((c) => c.stage === 'active') ?? cols[1] ?? cols[0]!).id);

  const sprint = await runWithAccount(acc, () =>
    runWithPermissionRole(adminId, () =>
      createBoardSprint(
        boardId,
        adminId,
        { name: `${MARK} Sprint 1`, goal: 'Закрыть тестовый поток', startsOn: '2026-12-01', endsOn: '2026-12-30', capacity: 30 },
        adminViewer,
      ),
    ),
  );
  sprintId = Number(sprint.id);
  await runWithAccount(acc, () =>
    runWithPermissionRole(adminId, () => startBoardSprint(boardId, sprintId, adminId, adminViewer)),
  );

  // Синтетический прогон агента для привязки в mcp_action_log.
  agentRunId = Number((await pool.query<{ id: number | string }>(
    `INSERT INTO dev_agent_runs (account_id, project_id, agent_user_id, initiator_id, title, status)
     VALUES ($1, $2, $3, $3, $4, 'running')
     RETURNING id`,
    [acc, projectId, adminId, `${MARK} Agent Run`],
  )).rows[0]!.id);

  // Две неразобранные задачи (без priority и module → обе видны в «Разборе» / list_inbox).
  const posTask = await createRecord(
    { objectTypeKey: 'task', title: `${MARK} Positive Task`, projectId, data: {}, assigneeIds: [adminId], dueAt: TEST_DUE_AT },
    adminId,
  );
  posTaskId = Number(posTask.id);

  const negTask = await createRecord(
    { objectTypeKey: 'task', title: `${MARK} Restricted Task`, projectId, data: {}, assigneeIds: [adminId], dueAt: TEST_DUE_AT },
    adminId,
  );
  negTaskId = Number(negTask.id);

  // API-ключи: оба ключа разрешают все инструменты жизненного цикла — отказ ограниченному
  // пользователю обязан приходить именно от доменного RBAC (403), а не от фильтра ключа.
  const adminKey = await runWithAccount(acc, () =>
    createApiKey(adminViewer, `${MARK} admin key`, acc, {}, { roleLimit: 'admin', allowedTools: LIFECYCLE_TOOLS }),
  );
  adminKeyId = adminKey.id;
  adminToken = adminKey.token;

  const restrictedKey = await runWithAccount(acc, () =>
    createApiKey(restrictedViewer, `${MARK} member key`, acc, {}, { roleLimit: 'member', allowedTools: LIFECYCLE_TOOLS }),
  );
  restrictedKeyId = restrictedKey.id;
  restrictedToken = restrictedKey.token;

  const users = new Map<number, 'admin' | 'member'>([
    [adminId, 'admin'],
    [restrictedId, 'member'],
  ]);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = Number(req.headers['x-test-user']);
    if (users.has(id)) {
      req.auth = {
        sessionId: 0,
        userId: id,
        accountId: acc,
        role: users.get(id),
        login: `${MARK}_${id}`,
        name: `${MARK}_${id}`,
        isStaff: true,
      } as never;
    }
    next();
  });
  app.use('/api', mcpRouter);
  app.use((err: { status?: number; name?: string; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err?.status ?? (err?.name === 'ZodError' ? 400 : 500)).json({ error: err?.message ?? 'Внутренняя ошибка' });
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
}, SLOW.timeout);

afterAll(async () => {
  await testMemberMcpAccess(acc, restrictedId, false);
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (!adminId) return;
  try {
    await pool.query(
      'DELETE FROM mcp_action_log WHERE account_id = $1 AND user_id = ANY($2::bigint[])',
      [acc, [adminId, restrictedId]],
    );
  } catch { /* ignore */ }
  try {
    if (agentRunId) {
      await pool.query('DELETE FROM dev_agent_runs WHERE account_id = $1 AND id = $2', [acc, agentRunId]);
    }
  } catch { /* ignore */ }
  try {
    if (boardId) {
      await pool.query('DELETE FROM dev_sprint_records WHERE account_id = $1 AND sprint_id = $2', [acc, sprintId]);
      await pool.query('DELETE FROM dev_board_sprints WHERE account_id = $1 AND board_id = $2', [acc, boardId]);
      await pool.query('DELETE FROM record_locations WHERE account_id = $1 AND board_id = $2', [acc, boardId]);
      await pool.query('DELETE FROM boards WHERE account_id = $1 AND id = $2', [acc, boardId]);
    }
  } catch { /* ignore */ }
  try {
    await pool.query('DELETE FROM api_keys WHERE account_id = $1 AND user_id = ANY($2::bigint[])', [acc, [adminId, restrictedId]]);
  } catch { /* ignore */ }
  try {
    await pool.query('DELETE FROM records WHERE account_id = $1 AND id = ANY($2::bigint[])', [acc, [posTaskId, negTaskId, projectId].filter(Boolean)]);
  } catch { /* ignore */ }
  try {
    await pool.query('UPDATE domain_events SET actor_id = NULL WHERE account_id = $1 AND actor_id = ANY($2::bigint[])', [acc, [adminId, restrictedId]]);
    await pool.query('DELETE FROM notifications WHERE user_id = ANY($1::bigint[])', [[adminId, restrictedId]]);
    await pool.query('DELETE FROM users WHERE account_id = $1 AND id = ANY($2::bigint[])', [acc, [adminId, restrictedId]]);
  } catch { /* ignore */ }
}, SLOW.timeout);

describe('MCP E2E: сквозной путь задачи от «Разбора» до «Готово» (#460)', () => {
  it('позитивный путь: Разбор → Оценка → Активный спринт → В работе → Готово + журнал действий MCP', SLOW, async () => {
    const runHeaders = { 'x-agent-run-id': String(agentRunId) };

    // 1. Задача видна в «Разборе» (list_inbox).
    const inbox = await callMcp(adminToken, 'list_inbox', { projectId, limit: 50 }, runHeaders);
    expect(inbox.error).toBeUndefined();
    const inboxItems = (inbox.result?.structuredContent?.items ?? []) as Array<{ id: number }>;
    expect(inboxItems.some((item) => item.id === posTaskId)).toBe(true);

    // 2. Принять из разбора на доску (triage_record accept).
    const triaged = await callMcp(adminToken, 'triage_record', {
      recordId: posTaskId,
      action: 'accept',
      reason: 'Принято в работу по итогам разбора',
      priority: 'P1',
      module: 'api',
      assigneeId: adminId,
      boardId,
    }, runHeaders);
    expect(triaged.error).toBeUndefined();
    expect(triaged.result?.structuredContent).toMatchObject({ ok: true, action: 'accept', recordId: posTaskId });

    // 3. Оценить задачу (set_estimate).
    const estimated = await callMcp(adminToken, 'set_estimate', {
      recordId: posTaskId,
      points: 5,
    }, runHeaders);
    expect(estimated.error).toBeUndefined();
    expect(estimated.result?.structuredContent).toEqual({ ok: true, recordId: posTaskId, points: 5 });

    // 4. Взять задачу в активный спринт (sprint_assign).
    const assigned = await callMcp(adminToken, 'sprint_assign', {
      boardId,
      sprintId,
      recordIds: [posTaskId],
    }, runHeaders);
    expect(assigned.error).toBeUndefined();

    // 5. Передвинуть карточку на доске в «В работе» и сменить статус на in_progress.
    const moved = await callMcp(adminToken, 'place_on_board', {
      recordId: posTaskId,
      columnId: activeColumnId,
    }, runHeaders);
    expect(moved.error).toBeUndefined();

    const started = await callMcp(adminToken, 'set_status', {
      recordId: posTaskId,
      statusKey: inProgressStatusKey,
    }, runHeaders);
    expect(started.error).toBeUndefined();
    expect(started.result?.structuredContent?.statusKey).toBe(inProgressStatusKey);

    // 6. Закрыть задачу в «Готово» (set_status done).
    const closed = await callMcp(adminToken, 'set_status', {
      recordId: posTaskId,
      statusKey: doneStatusKey,
    }, runHeaders);
    expect(closed.error).toBeUndefined();
    expect(closed.result?.structuredContent?.statusKey).toBe(doneStatusKey);

    // 7. Проверяем итоговое состояние задачи в БД.
    const dbTask = (await pool.query<{
      statusKey: string;
      statusActive: boolean;
      data: Record<string, unknown>;
      inSprint: boolean;
    }>(
      `SELECT s.key AS "statusKey", s.active AS "statusActive", r.data,
              EXISTS (SELECT 1 FROM dev_sprint_records sr WHERE sr.sprint_id = $2 AND sr.record_id = r.id) AS "inSprint"
         FROM records r
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.id = $1`,
      [posTaskId, sprintId],
    )).rows[0]!;
    expect(dbTask.statusKey).toBe(doneStatusKey);
    expect(dbTask.statusActive).toBe(false);
    expect(dbTask.inSprint).toBe(true);
    expect(Number(dbTask.data.estimate)).toBe(5);
    expect(dbTask.data.module).toBe('api');
    expect(Number(dbTask.data.priority)).toBe(1);

    // 8. Проверяем, что mcp_action_log зафиксировал КАЖДЫЙ шаг сценария с привязкой к ключу, прогону и задаче.
    const actionLogReply = await callMcp(adminToken, 'list_mcp_action_log', {
      agentRunId,
      apiKeyId: adminKeyId,
      limit: 50,
    });
    if (getEditionPlugin().isMcpToolAllowed('list_mcp_action_log')) {
      expect(actionLogReply.error).toBeUndefined();
      const logItems = (actionLogReply.result?.structuredContent?.items ?? []) as Array<{
        toolName: string;
        status: string;
        userId: number;
        apiKeyId: number | null;
        agentRunId: number | null;
        recordId: number | null;
        summary: string;
        durationMs: number;
      }>;

      const loggedTools = logItems.map((i) => i.toolName);
      for (const expectedTool of ['list_inbox', 'triage_record', 'set_estimate', 'sprint_assign', 'place_on_board', 'set_status']) {
        expect(loggedTools).toContain(expectedTool);
      }
      // set_status вызывался дважды (in_progress и done).
      expect(logItems.filter((i) => i.toolName === 'set_status')).toHaveLength(2);
      for (const item of logItems) {
        expect(item.status).toBe('ok');
        expect(item.userId).toBe(adminId);
        expect(item.apiKeyId).toBe(adminKeyId);
        expect(item.agentRunId).toBe(agentRunId);
        expect(item.durationMs).toBeGreaterThanOrEqual(0);
        expect(item.summary).not.toContain(adminToken);
      }
      expect(logItems.filter((i) => i.recordId === posTaskId).length).toBeGreaterThanOrEqual(6);
    } else {
      expect(actionLogReply.error?.data?.code).toBe('edition_capability_required');
    }
  });

  it('негативный RBAC-путь: ограниченный пользователь получает 403 на каждом шаге и не меняет состояние в БД', SLOW, async () => {
    const beforeSnapshot = (await pool.query<{
      statusId: number;
      data: Record<string, unknown>;
      inSprint: boolean;
      onBoard: boolean;
      comments: number;
    }>(
      `SELECT r.status_id AS "statusId", r.data,
              EXISTS (SELECT 1 FROM dev_sprint_records sr WHERE sr.record_id = r.id) AS "inSprint",
              EXISTS (SELECT 1 FROM record_locations rl WHERE rl.record_id = r.id) AS "onBoard",
              (SELECT count(*)::int FROM record_actions ra WHERE ra.record_id = r.id AND ra.type = 'comment') AS comments
         FROM records r WHERE r.id = $1`,
      [negTaskId],
    )).rows[0]!;

    // Проверяем прямые вызовы обработчиков MCP — каждый шаг обязан отказать строго со status 403.
    await runWithAccount(acc, () =>
      runWithPermissionRole(restrictedId, async () => {
        await expect(findTool('triage_record')!.handler({
          recordId: negTaskId, action: 'accept', reason: 'Попытка без прав', priority: 'P1', module: 'api', boardId,
        }, restrictedViewer)).rejects.toMatchObject({ status: 403 });

        await expect(findTool('set_estimate')!.handler({
          recordId: negTaskId, points: 8,
        }, restrictedViewer)).rejects.toMatchObject({ status: 403 });

        await expect(findTool('sprint_assign')!.handler({
          boardId, sprintId, recordIds: [negTaskId],
        }, restrictedViewer)).rejects.toMatchObject({ status: 403 });

        await expect(findTool('place_on_board')!.handler({
          recordId: negTaskId, columnId: backlogColumnId,
        }, restrictedViewer)).rejects.toMatchObject({ status: 403 });

        await expect(findTool('set_status')!.handler({
          recordId: negTaskId, statusKey: inProgressStatusKey,
        }, restrictedViewer)).rejects.toMatchObject({ status: 403 });

        await expect(findTool('set_status')!.handler({
          recordId: negTaskId, statusKey: doneStatusKey,
        }, restrictedViewer)).rejects.toMatchObject({ status: 403 });

        // Попытка прочитать чужой журнал действий MCP также → 403.
        await expect(findTool('list_mcp_action_log')!.handler({
          userId: adminId,
        }, restrictedViewer)).rejects.toMatchObject({ status: 403 });
      }),
    );

    // Те же шаги через HTTP POST /api/mcp возвращают JSON-RPC unauthorized (-32000) и пишутся в журнал как error.
    const rpcDeniedSteps: Array<[string, Record<string, unknown>]> = [
      ['triage_record', { recordId: negTaskId, action: 'accept', reason: 'Неавторизованный разбор', priority: 'P1', module: 'api', boardId }],
      ['set_estimate', { recordId: negTaskId, points: 8 }],
      ['sprint_assign', { boardId, sprintId, recordIds: [negTaskId] }],
      ['place_on_board', { recordId: negTaskId, columnId: activeColumnId }],
      ['set_status', { recordId: negTaskId, statusKey: inProgressStatusKey }],
      ['set_status', { recordId: negTaskId, statusKey: doneStatusKey }],
    ];
    for (const [toolName, args] of rpcDeniedSteps) {
      const reply = await callMcp(restrictedToken, toolName, args);
      expect(reply.error, `Ожидали отказ для ${toolName}`).toMatchObject({
        code: -32000,
        data: { code: 'forbidden' },
      });
    }

    // Состояние задачи в БД абсолютно не изменилось.
    const afterSnapshot = (await pool.query<{
      statusId: number;
      data: Record<string, unknown>;
      inSprint: boolean;
      onBoard: boolean;
      comments: number;
    }>(
      `SELECT r.status_id AS "statusId", r.data,
              EXISTS (SELECT 1 FROM dev_sprint_records sr WHERE sr.record_id = r.id) AS "inSprint",
              EXISTS (SELECT 1 FROM record_locations rl WHERE rl.record_id = r.id) AS "onBoard",
              (SELECT count(*)::int FROM record_actions ra WHERE ra.record_id = r.id AND ra.type = 'comment') AS comments
         FROM records r WHERE r.id = $1`,
      [negTaskId],
    )).rows[0]!;
    expect(afterSnapshot).toEqual(beforeSnapshot);

    // Отказы ограниченного пользователя зафиксированы в его собственном журнале со статусом error,
    // при этом чужие записи администратора ему не видны.
    const restrictedLog = await callMcp(restrictedToken, 'list_mcp_action_log', { apiKeyId: restrictedKeyId, limit: 20 });
    if (getEditionPlugin().isMcpToolAllowed('list_mcp_action_log')) {
      expect(restrictedLog.error).toBeUndefined();
      const deniedEntries = (restrictedLog.result?.structuredContent?.items ?? []) as Array<{
        toolName: string; status: string; userId: number; summary: string;
      }>;
      expect(deniedEntries.length).toBeGreaterThanOrEqual(6);
      expect(deniedEntries.every((e) => e.userId === restrictedId)).toBe(true);
      expect(deniedEntries.filter((e) => e.status === 'error').length).toBeGreaterThanOrEqual(6);
      expect(deniedEntries.every((e) => !e.summary.includes(restrictedToken))).toBe(true);
    } else {
      expect(restrictedLog.error?.data?.code).toBe('edition_capability_required');
    }
  });

  it('GET /api/mcp/action-log соблюдает RBAC (member видит только себя, admin — аккаунт) и RLS включён на mcp_action_log', SLOW, async () => {
    // RLS включён и принудителен (FORCE ROW LEVEL SECURITY).
    const rls = (await pool.query<{ rls: boolean; force: boolean }>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force
         FROM pg_class
        WHERE relname = 'mcp_action_log'`,
    )).rows[0];
    expect(rls).toEqual({ rls: true, force: true });

    // Без сессии → 401.
    const unauth = await fetch(`${baseUrl}/api/mcp/action-log`);
    expect(unauth.status).toBe(401);

    // Участник просит журнал другого пользователя → 403.
    const forbidden = await fetch(`${baseUrl}/api/mcp/action-log?userId=${adminId}`, {
      headers: { 'x-test-user': String(restrictedId) },
    });
    expect(forbidden.status).toBe(403);

    // Участник без userId видит только свои записи.
    const memberRes = await fetch(`${baseUrl}/api/mcp/action-log?limit=50`, {
      headers: { 'x-test-user': String(restrictedId) },
    });
    expect(memberRes.status).toBe(200);
    const memberBody = (await memberRes.json()) as { items: Array<{ userId: number }> };
    expect(memberBody.items.length).toBeGreaterThanOrEqual(6);
    expect(memberBody.items.every((i) => i.userId === restrictedId)).toBe(true);

    // Администратор видит записи по agentRunId и может фильтровать по пользователю/инструменту.
    const adminRes = await fetch(`${baseUrl}/api/mcp/action-log?agentRunId=${agentRunId}&toolName=triage_record`, {
      headers: { 'x-test-user': String(adminId) },
    });
    expect(adminRes.status).toBe(200);
    const adminBody = (await adminRes.json()) as { items: Array<{ userId: number; toolName: string; apiKeyId: number }> };
    expect(adminBody.items).toHaveLength(1);
    expect(adminBody.items[0]).toMatchObject({ userId: adminId, toolName: 'triage_record', apiKeyId: adminKeyId });
  });
});
