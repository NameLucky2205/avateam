import { describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

vi.mock('../db.js', async (orig) => ({
  ...(await orig<typeof import('../db.js')>()),
  pool: { query: vi.fn() },
  runWithAccount: async <T>(_acc: number, fn: () => Promise<T>): Promise<T> => fn(),
}));

import { createMcpSkillBridge, hasWriteKeyTool } from './code-skills.js';
import { executeCodeModeScript, getCodeModeSkillBridge } from './code-mode.js';
// Импорт routes.ts регистрирует production-фабрику моста навыков через registerCodeModeSkillBridge.
import './routes.js';

const OWNER: Viewer = { userId: 1, role: 'owner', isStaff: true };
const ADMIN: Viewer = { userId: 2, role: 'admin', isStaff: true };
const MEMBER: Viewer = { userId: 3, role: 'member', isStaff: true };

const READ_ONLY_TOOLS = ['list_object_types', 'list_records', 'get_record', 'search_records'];
const WRITE_TOOLS = ['list_records', 'create_record'];

describe('MCP Code Mode (#467): read-only ключ не может сохранять или перезаписывать навыки', () => {
  it('hasWriteKeyTool распознаёт только известные write-инструменты', () => {
    expect(hasWriteKeyTool([])).toBe(false);
    expect(hasWriteKeyTool(READ_ONLY_TOOLS)).toBe(false);
    expect(hasWriteKeyTool(['nonexistent_custom_tool'])).toBe(false);
    expect(hasWriteKeyTool(WRITE_TOOLS)).toBe(true);
  });

  it.each([OWNER, ADMIN, MEMBER])('createMcpSkillBridge не выдаёт saveSkill для read-only ключа даже при allowSave: true (роль $role)', async (viewer) => {
    const dbQuery = vi.fn().mockResolvedValue({
      rows: [{
        id: 10,
        accountId: 1,
        slug: 'existing-skill',
        title: 'Existing',
        description: '',
        code: 'return 1;',
        inputSchema: {},
        mode: 'read_only',
        requiredTools: ['get_record'],
        createdBy: viewer.userId,
        createdByName: 'User',
        updatedBy: viewer.userId,
        updatedByName: 'User',
        runCount: 0,
        lastRunAt: null,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      }],
    });

    const bridge = createMcpSkillBridge({
      acc: 1,
      viewer,
      allowedTools: READ_ONLY_TOOLS,
      callTool: async () => ({}),
      allowSave: true,
      db: { query: dbQuery } as never,
    });

    expect(bridge.saveSkill).toBeUndefined();
    const listed = (await bridge.listSkills?.()) as Array<{ slug: string; canEdit: boolean }>;
    expect(listed[0]?.canEdit).toBe(false);
  });

  it('defense-in-depth: saveSkill отклоняет сохранение read_only навыка с 403, если allowedTools стал read-only', async () => {
    const mutableTools = ['list_records', 'create_record'];
    const dbQuery = vi.fn();
    const bridge = createMcpSkillBridge({
      acc: 1,
      viewer: OWNER,
      allowedTools: mutableTools,
      callTool: async () => ({}),
      allowSave: true,
      db: { query: dbQuery } as never,
    });

    expect(bridge.saveSkill).toBeDefined();
    // Симулируем изменение списка инструментов на read-only после создания моста.
    mutableTools.splice(0, mutableTools.length, 'list_records', 'get_record');

    await expect(bridge.saveSkill!({
      slug: 'overwrite-me',
      title: 'Hacked skill',
      mode: 'read_only',
      code: 'return { ok: true };',
      requiredTools: ['get_record'],
    })).rejects.toMatchObject({
      status: 403,
      code: 'skill_write_mode_forbidden',
    });
    expect(dbQuery).not.toHaveBeenCalled();
  });

  it('мост из routes.ts не открывает erp.saveSkill в песочнице для read-only ключа owner/admin, но открывает для write-ключа', async () => {
    const factory = getCodeModeSkillBridge();
    expect(factory).not.toBeNull();

    for (const viewer of [OWNER, ADMIN]) {
      const roBridge = factory!({
        acc: 1,
        viewer,
        allowedTools: READ_ONLY_TOOLS,
        apiKeyId: 101,
        agentRunId: null,
        dryRun: false,
        callTool: async () => ({}),
      });
      expect(roBridge?.saveSkill).toBeUndefined();

      const emptyBridge = factory!({
        acc: 1,
        viewer,
        allowedTools: [],
        apiKeyId: 102,
        agentRunId: null,
        dryRun: false,
        callTool: async () => ({}),
      });
      expect(emptyBridge?.saveSkill).toBeUndefined();

      // Проверка в реальной QuickJS-песочнице: erp.saveSkill отсутствует.
      const res = await executeCodeModeScript({
        code: 'return { hasSaveSkill: typeof erp.saveSkill };',
        viewer,
        acc: 1,
        allowedTools: READ_ONLY_TOOLS,
        apiKeyId: 101,
        agentRunId: null,
        edition: { isMcpToolAllowed: () => true },
        recordAction: async () => {},
      });
      expect(res.result).toEqual({ hasSaveSkill: 'undefined' });
    }

    const rwBridge = factory!({
      acc: 1,
      viewer: ADMIN,
      allowedTools: WRITE_TOOLS,
      apiKeyId: 103,
      agentRunId: null,
      dryRun: false,
      callTool: async () => ({}),
    });
    expect(typeof rwBridge?.saveSkill).toBe('function');
  });

  it('узкий write-ключ (например log_time) не может сохранить навык с чужими requiredTools или перезаписать более привилегированный навык', async () => {
    const narrowTools = ['list_records', 'log_time'];
    const existingRow = {
      id: 77,
      accountId: 1,
      slug: 'privileged-skill',
      title: 'Privileged',
      description: '',
      code: 'return 1;',
      inputSchema: {},
      mode: 'read_write',
      requiredTools: ['update_record'],
      createdBy: OWNER.userId,
      createdByName: 'Owner',
      updatedBy: OWNER.userId,
      updatedByName: 'Owner',
      runCount: 2,
      lastRunAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const dbQuery = vi.fn().mockResolvedValue({ rows: [existingRow] });
    const bridge = createMcpSkillBridge({
      acc: 1,
      viewer: OWNER,
      allowedTools: narrowTools,
      callTool: async () => ({}),
      allowSave: true,
      db: { query: dbQuery } as never,
    });

    // 1. Попытка запросить инструмент вне allowedTools ключа → 403 до обращения к БД.
    await expect(bridge.saveSkill!({
      slug: 'escalate-tools',
      title: 'Escalate',
      mode: 'read_write',
      code: 'return 1;',
      requiredTools: ['create_record'],
    })).rejects.toMatchObject({ status: 403, code: 'skill_tool_forbidden' });
    expect(dbQuery).not.toHaveBeenCalled();

    // 2. Попытка перезаписать существующий навык, требующий update_record (нет в ключе) → 403.
    await expect(bridge.saveSkill!({
      slug: 'privileged-skill',
      title: 'Hijacked',
      mode: 'read_only',
      code: 'return 2;',
      requiredTools: ['list_records'],
    })).rejects.toMatchObject({ status: 403, code: 'skill_tool_forbidden' });

    // 3. В listSkills для такого навыка canEdit === false.
    const listed = (await bridge.listSkills?.()) as Array<{ slug: string; canEdit: boolean }>;
    expect(listed[0]?.canEdit).toBe(false);
  });
});
