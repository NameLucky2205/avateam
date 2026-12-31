import { afterEach, describe, expect, it, vi } from 'vitest';
import { tools } from './tools.js';
import { DEFAULT_KEY_TOOLS, READ_ONLY_KEY_TOOL_SET } from './key-policy.js';
import { withIdempotencySchema } from './idempotency.js';
import { searchMcpTools, DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT } from './code-search.js';
import {
  CODE_MODE_INSTRUCTIONS,
  CODE_MODE_TOOL_DEFS,
  executeCodeModeScript,
  handleCodeModeSearchTools,
  isCodeModeRequest,
  registerCodeModeSkillBridge,
} from './code-mode.js';
import type { Viewer } from '../records.js';

const ALLOW_ALL_EDITION = { isMcpToolAllowed: () => true };
const ALL_TOOL_NAMES = tools.map((t) => t.name);
const TEST_VIEWER: Viewer = { userId: 7, role: 'admin', isStaff: true };

afterEach(() => {
  registerCodeModeSkillBridge(null);
});

describe('MCP Code Mode — поиск инструментов (searchMcpTools)', () => {
  it('строго фильтрует по allowedTools и edition ДО поиска, группировки и подсчёта', () => {
    const restrictedAllowed = ['list_object_types', 'list_records', 'contract_list'];
    const communityEdition = {
      isMcpToolAllowed: (name: string) => name !== 'contract_list' && name !== 'list_mcp_action_log',
    };

    const summary = searchMcpTools({}, restrictedAllowed, communityEdition);
    expect(summary.totalAvailable).toBe(2);
    expect(summary.totalMatched).toBe(2);
    expect(summary.tools.map((t) => t.name)).toEqual(['list_object_types', 'list_records']);
    expect(summary.groups).toEqual([
      { key: 'records', name: expect.any(String), count: 2 },
    ]);

    // Прямой запрос запрещённого ключом или EE-инструмента не должен ничего раскрывать.
    const forbiddenByKey = searchMcpTools({ query: 'mail_list_mailboxes' }, restrictedAllowed, communityEdition);
    expect(forbiddenByKey.tools).toEqual([]);
    expect(forbiddenByKey.totalMatched).toBe(0);
    expect(forbiddenByKey.totalAvailable).toBe(2);

    const forbiddenByEdition = searchMcpTools({ query: 'contract_list' }, restrictedAllowed, communityEdition);
    expect(forbiddenByEdition.tools).toEqual([]);
    expect(forbiddenByEdition.totalMatched).toBe(0);
    expect(forbiddenByEdition.groups.some((g) => g.key === 'contracts')).toBe(false);
  });

  it('возвращает компактную сводку групп и до limit инструментов при пустом запросе', () => {
    const defaultSummary = searchMcpTools({}, [...DEFAULT_KEY_TOOLS], ALLOW_ALL_EDITION);
    expect(defaultSummary.totalAvailable).toBe(DEFAULT_KEY_TOOLS.length);
    expect(defaultSummary.totalMatched).toBe(DEFAULT_KEY_TOOLS.length);
    expect(defaultSummary.tools).toHaveLength(DEFAULT_SEARCH_LIMIT);
    expect(defaultSummary.groups.length).toBeGreaterThanOrEqual(4);
    expect(defaultSummary.groups.reduce((sum, g) => sum + g.count, 0)).toBe(defaultSummary.totalAvailable);
    // Почта и активность отсутствуют у ключа по умолчанию.
    expect(defaultSummary.groups.some((g) => g.key === 'mail' || g.key === 'mail_rules' || g.key === 'activity')).toBe(false);

    // Ограничение limit сверху до MAX_SEARCH_LIMIT (25).
    const capped = searchMcpTools({ limit: 999 }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(capped.tools).toHaveLength(MAX_SEARCH_LIMIT);
  });

  it('поддерживает поиск на русском и латинице с высшим весом имени, а также по категориям и параметрам', () => {
    const byExactName = searchMcpTools({ query: 'list_sprints' }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(byExactName.tools[0]?.name).toBe('list_sprints');

    const byRussian = searchMcpTools({ query: 'договор' }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(byRussian.tools.length).toBeGreaterThanOrEqual(2);
    expect(byRussian.tools.slice(0, 2).map((t) => t.name)).toEqual(
      expect.arrayContaining(['contract_list', 'contract_create']),
    );

    // Нормализация ё → е: «отчет» должен находить «отчёт».
    const byYoNormalized = searchMcpTools({ query: 'отчет' }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(byYoNormalized.tools.some((t) => t.name === 'dev_report_summary')).toBe(true);

    // Поиск по имени параметра inputSchema.properties (carryoverReleaseId).
    const byParam = searchMcpTools({ query: 'carryoverReleaseId' }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(byParam.tools.some((t) => t.name === 'close_release')).toBe(true);

    // Поиск по категории данных (wiki).
    const byCategory = searchMcpTools({ query: 'wiki' }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(byCategory.tools.length).toBeGreaterThan(0);
    expect(byCategory.tools[0]?.group).toBe('wiki');
  });

  it('фильтрует по group, readOnlyOnly и уважает includeSchema', () => {
    const planningOnly = searchMcpTools({ group: 'planning', limit: 25 }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(planningOnly.tools.length).toBeGreaterThan(0);
    expect(planningOnly.tools.every((t) => t.group === 'planning')).toBe(true);

    const readOnly = searchMcpTools({ readOnlyOnly: true, limit: 25 }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(readOnly.tools.length).toBeGreaterThan(0);
    expect(readOnly.tools.every((t) => t.readOnly === true && READ_ONLY_KEY_TOOL_SET.has(t.name))).toBe(true);

    const withoutSchema = searchMcpTools({ query: 'create_record', includeSchema: false }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(withoutSchema.tools[0]?.name).toBe('create_record');
    expect(withoutSchema.tools[0]?.inputSchema).toBeUndefined();

    const withSchema = searchMcpTools({ query: 'create_record', includeSchema: true }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(withSchema.tools[0]?.inputSchema?.properties).toHaveProperty('idempotencyKey');
    expect(withSchema.tools[0]?.categories).toContain('records');

    const readOnlyWithSchema = searchMcpTools({ query: 'list_object_types' }, ALL_TOOL_NAMES, ALLOW_ALL_EDITION);
    expect(readOnlyWithSchema.tools[0]?.inputSchema).toBeDefined();
    expect(readOnlyWithSchema.tools[0]?.inputSchema?.properties).not.toHaveProperty('idempotencyKey');
  });
});

describe('MCP Code Mode — метаинструменты, детектор и экономия токенов', () => {
  it('CODE_MODE_TOOL_DEFS содержит строго 2 инструмента и экономит >95% размера tools/list', () => {
    expect(CODE_MODE_TOOL_DEFS.map((t) => t.name)).toEqual(['search_tools', 'execute']);

    const fullToolsPayload = JSON.stringify({
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: withIdempotencySchema(t.inputSchema, READ_ONLY_KEY_TOOL_SET.has(t.name)),
      })),
    });
    const codeModePayload = JSON.stringify({ tools: CODE_MODE_TOOL_DEFS });

    const fullBytes = Buffer.byteLength(fullToolsPayload, 'utf8');
    const codeModeBytes = Buffer.byteLength(codeModePayload, 'utf8');
    const ratio = codeModeBytes / fullBytes;

    expect(codeModeBytes).toBeGreaterThanOrEqual(1200);
    expect(codeModeBytes).toBeLessThanOrEqual(2800);
    expect(ratio).toBeLessThan(0.05); // >95% экономия по байтам/токенам
    expect(CODE_MODE_INSTRUCTIONS).toContain('search_tools');
    expect(CODE_MODE_INSTRUCTIONS).toContain('erp.call');
  });

  it('isCodeModeRequest распознаёт ?mode=code и X-MCP-Mode: code (без учёта регистра)', () => {
    expect(isCodeModeRequest({ query: { mode: 'code' }, headers: {} })).toBe(true);
    expect(isCodeModeRequest({ query: { mode: 'CODE' }, headers: {} })).toBe(true);
    expect(isCodeModeRequest({ query: {}, headers: { 'x-mcp-mode': 'code' } })).toBe(true);
    expect(isCodeModeRequest({ query: {}, headers: { 'x-mcp-mode': 'Code' } })).toBe(true);
    expect(isCodeModeRequest({ query: {}, headers: {} })).toBe(false);
    expect(isCodeModeRequest({ query: { mode: 'standard' }, headers: { 'x-mcp-mode': 'default' } })).toBe(false);
  });
});

describe('MCP Code Mode — dryRun и мост навыков в executeCodeModeScript', () => {
  it('при dryRun=true пропускает чтение, принудительно выставляет dry_run=true для совместимых write-инструментов и блокирует остальные (403)', async () => {
    const invokeTool = vi.fn(async (opts: { toolName: string; rawArgs: unknown }) => ({
      output: { called: opts.toolName, args: opts.rawArgs },
      replayed: false,
      effectiveDryRun: opts.toolName === 'set_status',
      durationMs: 2,
    }));
    const recordAction = vi.fn(async () => undefined);

    // 1. Чтение + write-инструмент с поддержкой dry_run (даже если скрипт передал dry_run: false).
    const okOut = await executeCodeModeScript({
      code: `
        const types = await erp.call('list_object_types', {});
        const preview = await erp.call('set_status', { recordId: 10, statusKey: 'done', dry_run: false });
        return { types, preview };
      `,
      dryRun: true,
      viewer: TEST_VIEWER,
      acc: 1,
      allowedTools: ['list_object_types', 'set_status', 'create_record'],
      apiKeyId: 5,
      agentRunId: null,
      edition: ALLOW_ALL_EDITION,
      invokeTool,
      recordAction,
    });

    expect(okOut.dryRun).toBe(true);
    expect(okOut.result).toEqual({
      types: { called: 'list_object_types', args: {} },
      preview: { called: 'set_status', args: { recordId: 10, statusKey: 'done', dry_run: true } },
    });
    expect(invokeTool).toHaveBeenCalledTimes(2);
    expect(recordAction).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'code_execute',
      status: 'dry_run',
      apiKeyId: 5,
    }));

    // 2. Write-инструмент без поддержки dry_run (create_record) → 403 и не вызывает invokeTool.
    invokeTool.mockClear();
    recordAction.mockClear();

    await expect(
      executeCodeModeScript({
        code: `return await erp.call('create_record', { objectTypeKey: 'task', title: 'Test' });`,
        dryRun: true,
        viewer: TEST_VIEWER,
        acc: 1,
        allowedTools: ['create_record'],
        apiKeyId: 5,
        agentRunId: null,
        edition: ALLOW_ALL_EDITION,
        invokeTool,
        recordAction,
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'dry_run_not_supported',
      message: 'Инструмент "create_record" не поддерживает dryRun=true — отмените dryRun после проверки',
    });

    expect(invokeTool).not.toHaveBeenCalled();
    expect(recordAction).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'create_record',
      status: 'error',
    }));
    expect(recordAction).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'code_execute',
      status: 'error',
    }));
  });

  it('подключает опциональный мост навыков (registerCodeModeSkillBridge) к search_tools и execute', async () => {
    const recordAction = vi.fn(async () => undefined);
    registerCodeModeSkillBridge(() => ({
      listSkills: async () => [
        { slug: 'overdue-tasks', title: 'Просроченные задачи', description: 'Сводка по просрочкам' },
        { slug: 'deal-funnel', title: 'Воронка сделок', description: 'Отчёт по продажам' },
      ],
      runSkill: async (slug, inp) => ({ slug, echoed: inp }),
    }));

    const searchRes = await handleCodeModeSearchTools({
      rawArgs: { query: 'просроч' },
      viewer: TEST_VIEWER,
      acc: 1,
      allowedTools: [...DEFAULT_KEY_TOOLS],
      apiKeyId: 11,
      agentRunId: null,
      edition: ALLOW_ALL_EDITION,
      recordAction,
    });
    expect(searchRes.skills).toEqual([
      { slug: 'overdue-tasks', title: 'Просроченные задачи', description: 'Сводка по просрочкам' },
    ]);

    const execRes = await executeCodeModeScript({
      code: `
        const skills = await erp.listSkills();
        const out = await erp.runSkill(skills[0].slug, { limit: 3 });
        return { count: skills.length, out };
      `,
      viewer: TEST_VIEWER,
      acc: 1,
      allowedTools: [...DEFAULT_KEY_TOOLS],
      apiKeyId: 11,
      agentRunId: null,
      edition: ALLOW_ALL_EDITION,
      invokeTool: vi.fn(async () => ({ output: null, replayed: false, effectiveDryRun: false, durationMs: 1 })),
      recordAction,
    });

    expect(execRes.result).toEqual({
      count: 2,
      out: { slug: 'overdue-tasks', echoed: { limit: 3 } },
    });
  });
});
