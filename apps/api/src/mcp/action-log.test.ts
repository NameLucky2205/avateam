// Unit-тесты журнала действий MCP-агента (GitLab #458).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db.js';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../metamodel.js')>();
  return { ...actual, accountId: mocks.accountId };
});

import {
  extractActionRecordId,
  listMcpActionLog,
  parseAgentRunHeader,
  recordMcpAction,
  sanitizeActionSummary,
  scrubSensitiveText,
} from './action-log.js';
import { DEFAULT_KEY_TOOLS, keyToolCatalog } from './key-policy.js';
import { findTool, type McpTool } from './tools.js';

const ADMIN: Viewer = { userId: 1, role: 'admin', isStaff: true };
const MEMBER: Viewer = { userId: 42, role: 'member', isStaff: true };
const EXTERNAL: Viewer = { userId: 99, role: 'member', isStaff: false };

function tool(name: string): McpTool {
  const found = findTool(name);
  if (!found) throw new Error(`Инструмент ${name} не зарегистрирован`);
  return found;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountId.mockResolvedValue(1);
});

describe('безопасность и очистка сводки журнала действий MCP (#458)', () => {
  it('никогда не включает секреты, API-ключи, пароли, заголовки авторизации и тела писем', () => {
    const summary = sanitizeActionSummary(
      'mail_get_message',
      {
        mailboxId: 7,
        messageId: 123,
        subject: 'Конфиденциальный договор',
        body: 'Секретное тело письма с паролем',
        html: '<p>HTML письма</p>',
        authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload12345.sig12345678',
        apiKey: ['mcp', 'abcdef1234567890abcdef'].join('_'),
        password: 'SuperSecretPassword!',
        secret: 'top-secret',
      },
      { status: 'ok' },
    );

    expect(summary).toContain('mailboxId=7');
    expect(summary).toContain('messageId=123');
    expect(summary).not.toContain('Конфиденциальный договор');
    expect(summary).not.toContain('Секретное тело письма');
    expect(summary).not.toContain('HTML письма');
    expect(summary).not.toContain('mcp_abcdef');
    expect(summary).not.toContain('SuperSecretPassword');
    expect(summary).not.toContain('top-secret');
    expect(summary).not.toContain('eyJhbGci');
  });

  it('вычищает токены, ключи и пароли из текста ошибок и строковых аргументов', () => {
    const fakeMcpKey = ['mcp', '1234567890abcdef'].join('_');
    const fakeGlToken = ['glpat', 'abcdef123456'].join('-');
    const cleaned = scrubSensitiveText(
      [`Authorization: Bearer secret_token_12345; key=${fakeMcpKey}; ${fakeGlToken}; password=MyPass99; -----BEGIN `, 'PRIVATE KEY-----\nABC\n-----END ', 'PRIVATE KEY-----'].join(''),
    );
    expect(cleaned).not.toContain('secret_token_12345');
    expect(cleaned).not.toContain(fakeMcpKey);
    expect(cleaned).not.toContain(fakeGlToken);
    expect(cleaned).not.toContain('MyPass99');
    expect(cleaned).not.toContain('ABC');

    const errSummary = sanitizeActionSummary(
      'set_status',
      { recordId: 55, statusKey: 'done', dry_run: false },
      { status: 'error', error: new Error('fail with Bearer my_leak_token_999 and password=qwerty') },
    );
    expect(errSummary).toContain('recordId=55');
    expect(errSummary).not.toContain('my_leak_token_999');
    expect(errSummary).not.toContain('qwerty');
  });

  it('extractActionRecordId и parseAgentRunHeader корректно извлекают положительные id', () => {
    expect(extractActionRecordId('set_status', { recordId: 42 })).toBe(42);
    expect(extractActionRecordId('create_record', { title: 'x' }, { id: 88 })).toBe(88);
    expect(extractActionRecordId('sprint_assign', { recordIds: [15] })).toBe(15);
    expect(extractActionRecordId('sprint_assign', { recordIds: [15, 16] })).toBeNull();
    expect(parseAgentRunHeader('123')).toBe(123);
    expect(parseAgentRunHeader('abc')).toBeNull();
    expect(parseAgentRunHeader('-5')).toBeNull();
  });
});

describe('запись и чтение журнала действий MCP с RBAC (#458)', () => {
  it('recordMcpAction пишет строку в mcp_action_log и не роняет выполнение при сбое БД', async () => {
    const fakeDb: Db = { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 1 }) };
    await recordMcpAction(
      {
        accountId: 1,
        userId: 42,
        apiKeyId: 9,
        agentRunId: 3,
        toolName: 'set_status',
        recordId: 100,
        status: 'ok',
        summary: 'recordId=100, apiKey=mcp_secret_should_redact',
        durationMs: 25,
      },
      fakeDb,
    );
    expect(fakeDb.query).toHaveBeenCalledTimes(1);
    const params = (fakeDb.query as ReturnType<typeof vi.fn>).mock.calls[0]![1] as unknown[];
    expect(params[0]).toBe(1);
    expect(params[1]).toBe(42);
    expect(params[2]).toBe(9);
    expect(params[3]).toBe(3);
    expect(params[4]).toBe('set_status');
    expect(params[5]).toBe(100);
    expect(params[6]).toBe('ok');
    expect(String(params[7])).not.toContain('mcp_secret_should_redact');
    expect(params[8]).toBe(25);

    const brokenDb: Db = { query: vi.fn().mockRejectedValue(new Error('db unavailable')) };
    await expect(
      recordMcpAction(
        {
          accountId: 1, userId: 42, apiKeyId: null, agentRunId: null,
          toolName: 'get_record', recordId: 1, status: 'ok', summary: 'ok', durationMs: 1,
        },
        brokenDb,
      ),
    ).resolves.toBeUndefined();
  });

  it('listMcpActionLog применяет RBAC: внешний → 403, участник видит только себя, админ — весь аккаунт', async () => {
    await expect(listMcpActionLog({}, EXTERNAL, 1)).rejects.toMatchObject({ status: 403 });
    await expect(listMcpActionLog({ userId: 999 }, MEMBER, 1)).rejects.toMatchObject({ status: 403 });

    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: 1, accountId: 1, userId: 42, userName: 'Участник', userLogin: 'u42', userKind: 'staff',
        apiKeyId: 5, apiKeyName: 'Ключ агента', agentRunId: null, toolName: 'get_record',
        recordId: 10, status: 'ok', summary: 'id=10', durationMs: 12, createdAt: '2026-12-15T10:00:00.000Z',
      }],
    });
    const memberRes = await listMcpActionLog({ toolName: 'get_record', limit: 20 }, MEMBER, 1);
    expect(memberRes.count).toBe(1);
    const [memberSql, memberParams] = mocks.query.mock.calls[0]!;
    expect(String(memberSql)).toContain('l.user_id = $2');
    expect(memberParams).toEqual([1, 42, 'get_record', 20]);

    mocks.query.mockResolvedValueOnce({ rows: [] });
    await listMcpActionLog({
      apiKeyId: 5, userId: 42, agentRunId: 7, toolName: 'set_status', status: 'dry_run',
      from: '2026-12-01T00:00:00.000Z', to: '2026-12-31T23:59:59.000Z', limit: 10,
    }, ADMIN, 1);
    const [adminSql, adminParams] = mocks.query.mock.calls[1]!;
    expect(String(adminSql)).toContain('l.api_key_id =');
    expect(String(adminSql)).toContain('l.agent_run_id =');
    expect(String(adminSql)).toContain('l.created_at >=');
    expect(adminParams).toEqual([
      1, 42, 5, 7, 'set_status', 'dry_run',
      '2026-12-01T00:00:00.000Z', '2026-12-31T23:59:59.000Z', 10,
    ]);
  });

  it('MCP-инструмент list_mcp_action_log зарегистрирован в key-policy как чтение в группе agent', async () => {
    expect(DEFAULT_KEY_TOOLS).toContain('list_mcp_action_log');
    expect(keyToolCatalog().find((t) => t.name === 'list_mcp_action_log')).toMatchObject({
      group: 'agent', readOnly: true, byDefault: true,
    });

    mocks.query.mockResolvedValueOnce({ rows: [] });
    const res = await tool('list_mcp_action_log').handler({ toolName: 'triage_record', limit: 5 }, ADMIN);
    expect(res).toEqual({ items: [], count: 0, limit: 5 });
  });
});
