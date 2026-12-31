// Интеграционные тесты MCP Code Mode на живой Express + PostgreSQL:
//   • POST /api/mcp?mode=code и X-MCP-Mode: code vs обычный POST /api/mcp;
//   • initialize возвращает инструкции Code Mode;
//   • tools/list возвращает ровно 2 инструмента (search_tools, execute) с экономией >95%;
//   • search_tools скрывает инструменты вне allowedTools ключа и заблокированные в mcp_access_policy (blocked_categories);
//   • execute связывает несколько erp.call (list_object_types + list_records), фильтрует в JS, логирует в mcp_action_log;
//   • execute при попытке вызвать запрещённый инструмент (mail_list_mailboxes) возвращает 403 и пишет error в журнал;
//   • execute с бесконечным циклом while (true) {} корректно останавливается по таймауту без падения Express.
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, type Viewer } from '../src/records.js';
import { createApiKey } from '../src/mcp/keys.js';
import { DEFAULT_KEY_TOOLS } from '../src/mcp/key-policy.js';
import { mcpRouter } from '../src/mcp/routes.js';
import { loadEditionPlugin } from '../src/edition/loader.js';
import { TEST_DUE_AT } from './task-fixture.js';

const SLOW = { timeout: 60_000 };
const MARK = `MCPCM${Date.now()}`;

interface RpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: { code?: string; hint?: string; allowed?: string[] } };
}

let acc: number;
let adminId: number;
let adminViewer: Viewer;
let defaultKeyId: number;
let defaultToken: string;
let projectId: number;
let taskAId: number;
let taskBId: number;
let agentRunId: number;

// Изолированный синтетический аккаунт для проверки mcp_access_policy.blocked_categories
// без влияния на параллельные интеграционные тесты в основном аккаунте.
let policyAcc: number;
let policyAdminId: number;
let policyToken: string;

let server: Server;
let baseUrl: string;

async function postRpc(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  opts: { query?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; rawText: string; body: RpcResponse }> {
  const url = `${baseUrl}/api/mcp${opts.query ? `?${opts.query}` : ''}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      ...(opts.headers ?? {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${method}-${Date.now()}`,
      method,
      params,
    }),
  });
  const rawText = await res.text();
  return { status: res.status, rawText, body: JSON.parse(rawText) as RpcResponse };
}

beforeAll(async () => {
  await loadEditionPlugin();
  acc = await accountId();

  const userRow = (await runWithAccount(acc, () => pool.query<{ id: number | string }>(
    `INSERT INTO users (account_id, login, name, role, kind, status)
     VALUES ($1, $2, $2, 'admin', 'staff', 'active')
     RETURNING id`,
    [acc, `${MARK}_admin`],
  ))).rows[0]!;
  adminId = Number(userRow.id);
  adminViewer = { userId: adminId, role: 'admin', isStaff: true };

  await runWithAccount(acc, () => pool.query(
    `INSERT INTO team_members (team_id, user_id)
     SELECT t.id, $2 FROM teams t WHERE t.account_id = $1 AND t.is_default
     ON CONFLICT DO NOTHING`,
    [acc, adminId],
  ));

  // Синтетический проект и 2 задачи для цепочки list_object_types + list_records внутри execute.
  const project = await runWithAccount(acc, () => createRecord(
    { objectTypeKey: 'project', title: `${MARK} Code Mode Project`, data: {}, assigneeIds: [adminId] },
    adminId,
  ));
  projectId = Number(project.id);

  const taskA = await runWithAccount(acc, () => createRecord(
    {
      objectTypeKey: 'task',
      title: `${MARK} ALPHA Urgent`,
      projectId,
      data: { priority: 1 },
      assigneeIds: [adminId],
      dueAt: TEST_DUE_AT,
    },
    adminId,
  ));
  taskAId = Number(taskA.id);

  const taskB = await runWithAccount(acc, () => createRecord(
    {
      objectTypeKey: 'task',
      title: `${MARK} BETA Regular`,
      projectId,
      data: { priority: 3 },
      assigneeIds: [adminId],
      dueAt: TEST_DUE_AT,
    },
    adminId,
  ));
  taskBId = Number(taskB.id);

  agentRunId = Number((await runWithAccount(acc, () => pool.query<{ id: number | string }>(
    `INSERT INTO dev_agent_runs (account_id, project_id, agent_user_id, initiator_id, title, status)
     VALUES ($1, $2, $3, $3, $4, 'running')
     RETURNING id`,
    [acc, projectId, adminId, `${MARK} Code Mode Run`],
  ))).rows[0]!.id);

  // Ключ с набором по умолчанию (только чтение, без mail_* и без write-инструментов).
  const key = await runWithAccount(acc, () =>
    createApiKey(adminViewer, `${MARK} default key`, acc, {}, {
      roleLimit: 'admin',
      allowedTools: [...DEFAULT_KEY_TOOLS],
    }),
  );
  defaultKeyId = key.id;
  defaultToken = key.token;

  // Отдельный изолированный аккаунт для теста blocked_categories в mcp_access_policy.
  policyAcc = Number((await pool.query<{ id: number | string }>(
    "SELECT nextval(pg_get_serial_sequence('accounts', 'id')) AS id",
  )).rows[0]!.id);
  await runWithAccount(policyAcc, async () => {
    await pool.query(
      'INSERT INTO accounts (id, name) OVERRIDING SYSTEM VALUE VALUES ($1, $2)',
      [policyAcc, `${MARK}_policy_acc`],
    );
    const pUser = (await pool.query<{ id: number | string }>(
      `INSERT INTO users (account_id, login, name, role, kind, status)
       VALUES ($1, $2, $2, 'admin', 'staff', 'active')
       RETURNING id`,
      [policyAcc, `${MARK}_policy_admin`],
    )).rows[0]!;
    policyAdminId = Number(pUser.id);

    const pKey = await createApiKey(
      { userId: policyAdminId, role: 'admin', isStaff: true },
      `${MARK} policy key`,
      policyAcc,
      {},
      { roleLimit: 'admin', allowedTools: ['my_tasks', 'wiki_search', 'wiki_get', 'mail_list_mailboxes', 'list_users'] },
    );
    policyToken = pKey.token;

    // Блокируем категории 'wiki' и 'mail' политикой организации.
    await pool.query(
      `INSERT INTO mcp_access_policy (account_id, mode, blocked_categories)
       VALUES ($1, 'all', $2::text[])`,
      [policyAcc, ['wiki', 'mail']],
    );
  });

  const app = express();
  app.use(express.json());
  app.use('/api', mcpRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
}, SLOW.timeout);

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (acc && adminId) {
    await runWithAccount(acc, async () => {
      try {
        await pool.query('DELETE FROM mcp_action_log WHERE account_id = $1 AND user_id = $2', [acc, adminId]);
      } catch { /* ignore */ }
      try {
        if (agentRunId) {
          await pool.query('DELETE FROM dev_agent_runs WHERE account_id = $1 AND id = $2', [acc, agentRunId]);
        }
      } catch { /* ignore */ }
      for (const recId of [taskAId, taskBId, projectId]) {
        if (!recId) continue;
        try {
          await pool.query('DELETE FROM records WHERE account_id = $1 AND id = $2', [acc, recId]);
        } catch { /* ignore */ }
      }
      try {
        await pool.query('DELETE FROM api_keys WHERE account_id = $1 AND user_id = $2', [acc, adminId]);
        await pool.query('DELETE FROM team_members WHERE user_id = $1', [adminId]);
        await pool.query('DELETE FROM users WHERE account_id = $1 AND id = $2', [acc, adminId]);
      } catch { /* ignore */ }
    });
  }
  if (policyAcc) {
    await runWithAccount(policyAcc, async () => {
      try {
        await pool.query('DELETE FROM mcp_action_log WHERE account_id = $1', [policyAcc]);
        await pool.query('DELETE FROM api_keys WHERE account_id = $1', [policyAcc]);
        await pool.query('DELETE FROM mcp_access_policy WHERE account_id = $1', [policyAcc]);
        await pool.query('DELETE FROM users WHERE account_id = $1', [policyAcc]);
        await pool.query('DELETE FROM accounts WHERE id = $1', [policyAcc]);
      } catch { /* ignore */ }
    });
  }
}, SLOW.timeout);

describe('MCP Code Mode — интеграция Express + PostgreSQL', () => {
  it('initialize возвращает инструкции Code Mode, а tools/list отдаёт строго 2 инструмента (query и header)', SLOW, async () => {
    const stdInit = await postRpc(defaultToken, 'initialize', { protocolVersion: '2025-03-26' });
    expect(stdInit.status).toBe(200);
    expect(stdInit.body.error).toBeUndefined();
    const stdInstructions = String(stdInit.body.result?.instructions ?? '');
    expect(stdInstructions).not.toContain('Режим MCP Code Mode');

    const queryInit = await postRpc(defaultToken, 'initialize', { protocolVersion: '2025-03-26' }, { query: 'mode=code' });
    expect(queryInit.status).toBe(200);
    expect(queryInit.body.error).toBeUndefined();
    expect(String(queryInit.body.result?.instructions ?? '')).toContain('Режим MCP Code Mode');
    expect(String(queryInit.body.result?.instructions ?? '')).toContain('erp.call');

    const headerInit = await postRpc(
      defaultToken,
      'initialize',
      { protocolVersion: '2025-03-26' },
      { headers: { 'X-MCP-Mode': 'CODE' } },
    );
    expect(headerInit.status).toBe(200);
    expect(String(headerInit.body.result?.instructions ?? '')).toContain('Режим MCP Code Mode');

    // Сравнение tools/list: стандартный режим vs Code Mode (query и header).
    const stdList = await postRpc(defaultToken, 'tools/list');
    const stdTools = (stdList.body.result?.tools ?? []) as Array<{ name: string }>;
    expect(stdTools.length).toBeGreaterThan(20);

    const codeListByQuery = await postRpc(defaultToken, 'tools/list', {}, { query: 'mode=code' });
    const codeToolsQuery = (codeListByQuery.body.result?.tools ?? []) as Array<{ name: string }>;
    expect(codeToolsQuery.map((t) => t.name)).toEqual(['search_tools', 'execute']);

    const codeListByHeader = await postRpc(defaultToken, 'tools/list', {}, { headers: { 'X-MCP-Mode': 'code' } });
    const codeToolsHeader = (codeListByHeader.body.result?.tools ?? []) as Array<{ name: string }>;
    expect(codeToolsHeader.map((t) => t.name)).toEqual(['search_tools', 'execute']);

    // В Code Mode размер ответа tools/list радикально меньше полного каталога.
    expect(Buffer.byteLength(codeListByQuery.rawText, 'utf8')).toBeLessThan(
      Buffer.byteLength(stdList.rawText, 'utf8') * 0.15,
    );
  });

  it('search_tools скрывает запрещённые ключом инструменты и категории из mcp_access_policy.blocked_categories', SLOW, async () => {
    // 1. Ключ по умолчанию не имеет mail_* и create_record.
    const mailSearch = await postRpc(
      defaultToken,
      'tools/call',
      { name: 'search_tools', arguments: { query: 'mail' } },
      { query: 'mode=code' },
    );
    expect(mailSearch.body.error).toBeUndefined();
    const mailContent = mailSearch.body.result?.structuredContent as {
      tools: Array<{ name: string }>;
      groups: Array<{ key: string }>;
    };
    expect(mailContent.tools.some((t) => t.name.startsWith('mail_'))).toBe(false);
    expect(mailContent.groups.some((g) => g.key === 'mail' || g.key === 'mail_rules')).toBe(false);

    const createSearch = await postRpc(
      defaultToken,
      'tools/call',
      { name: 'search_tools', arguments: { query: 'create_record' } },
      { query: 'mode=code' },
    );
    const createContent = createSearch.body.result?.structuredContent as { tools: Array<{ name: string }> };
    expect(createContent.tools.some((t) => t.name === 'create_record')).toBe(false);

    // 2. Изолированный аккаунт с blocked_categories = ['wiki', 'mail']:
    // даже несмотря на то что в api_keys.allowed_tools выданы wiki_search, wiki_get, mail_list_mailboxes,
    // search_tools не должен показывать ни wiki, ни mail.
    const policySummary = await postRpc(
      policyToken,
      'tools/call',
      { name: 'search_tools', arguments: {} },
      { headers: { 'X-MCP-Mode': 'code' } },
    );
    expect(policySummary.body.error).toBeUndefined();
    const pContent = policySummary.body.result?.structuredContent as {
      totalAvailable: number;
      tools: Array<{ name: string }>;
      groups: Array<{ key: string }>;
    };
    expect(pContent.tools.map((t) => t.name).sort()).toEqual(['list_users', 'my_tasks']);
    expect(pContent.totalAvailable).toBe(2);
    expect(pContent.groups.some((g) => g.key === 'wiki' || g.key === 'mail')).toBe(false);

    const blockedWikiSearch = await postRpc(
      policyToken,
      'tools/call',
      { name: 'search_tools', arguments: { query: 'wiki_search' } },
      { query: 'mode=code' },
    );
    const blockedWiki = blockedWikiSearch.body.result?.structuredContent as { tools: Array<{ name: string }> };
    expect(blockedWiki.tools).toEqual([]);
  });

  it('execute связывает list_object_types + list_records, фильтрует в JS и пишет все шаги в mcp_action_log', SLOW, async () => {
    const execReply = await postRpc(
      defaultToken,
      'tools/call',
      {
        name: 'execute',
        arguments: {
          code: `
            const types = await erp.call('list_object_types', {});
            const taskType = types.find((t) => t.key === 'task');
            const records = await erp.call('list_records', {
              objectTypeKey: taskType.key,
              projectId: ${projectId},
              limit: 50,
            });
            const items = Array.isArray(records) ? records : (records.items ?? records.data ?? []);
            const urgent = items.filter((r) => String(r.title).includes('ALPHA'));
            console.log('Отфильтровано:', urgent.length, 'из', items.length);
            return {
              taskTypeKey: taskType.key,
              totalInProject: items.length,
              urgentIds: urgent.map((r) => r.id),
              urgentTitles: urgent.map((r) => r.title),
            };
          `,
        },
      },
      {
        query: 'mode=code',
        headers: { 'X-Agent-Run-Id': String(agentRunId) },
      },
    );

    expect(execReply.status).toBe(200);
    expect(execReply.body.error).toBeUndefined();

    const sc = execReply.body.result?.structuredContent as {
      result: { taskTypeKey: string; totalInProject: number; urgentIds: number[]; urgentTitles: string[] };
      logs: string[];
      toolCalls: Array<{ tool: string; ok: boolean }>;
      stats: { callsCount: number };
      dryRun: boolean;
    };
    expect(sc.dryRun).toBe(false);
    expect(sc.result.taskTypeKey).toBe('task');
    expect(sc.result.totalInProject).toBeGreaterThanOrEqual(2);
    expect(sc.result.urgentIds).toEqual([taskAId]);
    expect(sc.result.urgentTitles).toEqual([`${MARK} ALPHA Urgent`]);
    expect(sc.logs).toEqual([`Отфильтровано: 1 из ${sc.result.totalInProject}`]);
    expect(sc.stats.callsCount).toBe(2);
    expect(sc.toolCalls.map((c) => ({ tool: c.tool, ok: c.ok }))).toEqual([
      { tool: 'list_object_types', ok: true },
      { tool: 'list_records', ok: true },
    ]);

    // Проверяем реальные строки в mcp_action_log: все 3 события с одним api_key_id и agent_run_id.
    const logRows = (await runWithAccount(acc, () => pool.query<{
      toolName: string;
      status: string;
      apiKeyId: number;
      agentRunId: number;
    }>(
      `SELECT tool_name AS "toolName", status, api_key_id AS "apiKeyId", agent_run_id AS "agentRunId"
         FROM mcp_action_log
        WHERE account_id = $1 AND api_key_id = $2 AND agent_run_id = $3
        ORDER BY id ASC`,
      [acc, defaultKeyId, agentRunId],
    ))).rows;

    expect(logRows.map((r) => ({ toolName: r.toolName, status: r.status }))).toEqual([
      { toolName: 'list_object_types', status: 'ok' },
      { toolName: 'list_records', status: 'ok' },
      { toolName: 'code_execute', status: 'ok' },
    ]);
    expect(logRows.every((r) => r.apiKeyId === defaultKeyId && r.agentRunId === agentRunId)).toBe(true);
  });

  it('execute отклоняет запрещённый инструмент (mail_list_mailboxes) с 403, логирует error и отклоняет прямой вызов чужого имени', SLOW, async () => {
    // Прямой tools/call к обычному инструменту в Code Mode → -32601 с подсказкой на search_tools / execute.
    const directReply = await postRpc(
      defaultToken,
      'tools/call',
      { name: 'list_object_types', arguments: {} },
      { query: 'mode=code' },
    );
    expect(directReply.body.error).toMatchObject({
      code: -32601,
      data: { code: 'code_mode_tool_only', allowed: ['search_tools', 'execute'] },
    });

    // Внутри execute попытка вызвать mail_list_mailboxes на ключе по умолчанию → 403 (-32000 tool_not_allowed).
    const deniedReply = await postRpc(
      defaultToken,
      'tools/call',
      {
        name: 'execute',
        arguments: {
          code: `return await erp.call('mail_list_mailboxes', {});`,
        },
      },
      { headers: { 'X-MCP-Mode': 'code' } },
    );
    expect(deniedReply.status).toBe(200);
    expect(deniedReply.body.error).toMatchObject({
      code: -32000,
      data: { code: 'tool_not_allowed' },
    });
    expect(deniedReply.body.error?.data?.hint).toContain('mail_list_mailboxes');

    // Проверяем запись об отказе в mcp_action_log.
    const errRows = (await runWithAccount(acc, () => pool.query<{ toolName: string; status: string }>(
      `SELECT tool_name AS "toolName", status
         FROM mcp_action_log
        WHERE account_id = $1 AND api_key_id = $2 AND status = 'error'
          AND tool_name IN ('mail_list_mailboxes', 'code_execute')
        ORDER BY id DESC
        LIMIT 10`,
      [acc, defaultKeyId],
    ))).rows;
    expect(errRows.some((r) => r.toolName === 'mail_list_mailboxes' && r.status === 'error')).toBe(true);
    expect(errRows.some((r) => r.toolName === 'code_execute' && r.status === 'error')).toBe(true);
  });

  it('execute прерывает бесконечный цикл while (true) {} по таймауту без падения Express', SLOW, async () => {
    const started = Date.now();
    const timeoutReply = await postRpc(
      defaultToken,
      'tools/call',
      {
        name: 'execute',
        arguments: {
          code: 'while (true) {}',
          timeoutMs: 250,
        },
      },
      { query: 'mode=code' },
    );
    const elapsed = Date.now() - started;

    expect(timeoutReply.status).toBe(200);
    expect(timeoutReply.body.error).toMatchObject({
      code: -32602,
      data: { code: 'sandbox_timeout' },
    });
    expect(elapsed).toBeLessThan(4000);

    // Express и QuickJS-песочница живы и штатно обрабатывают следующий запрос.
    const aliveReply = await postRpc(
      defaultToken,
      'tools/call',
      { name: 'execute', arguments: { code: 'return { ok: true, toolsCount: erp.tools.length };' } },
      { headers: { 'X-MCP-Mode': 'code' } },
    );
    expect(aliveReply.status).toBe(200);
    expect(aliveReply.body.error).toBeUndefined();
    expect(aliveReply.body.result?.structuredContent).toMatchObject({
      result: { ok: true },
    });
  });
});
