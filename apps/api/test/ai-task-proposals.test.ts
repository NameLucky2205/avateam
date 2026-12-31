import { beforeEach, describe, expect, it, vi } from 'vitest';
const { chat, runTool } = vi.hoisted(() => ({ chat: vi.fn(), runTool: vi.fn() }));
vi.mock('../src/ai/provider.js', async original => ({ ...await original<object>(), getAiProvider: () => ({ chat }) }));
vi.mock('../src/ai/chat-tools.js', async original => ({ ...await original<object>(), runChatTool: runTool }));
vi.mock('../src/ai/assistant-invoke.js', async original => ({ ...await original<object>(), invokeAssistantTool: (name: string, args: Record<string, unknown>, viewer: unknown) => runTool(name, args, viewer) }));
import { runAiAgent } from '../src/ai/agents.js';
import { parseTextToolCalls } from '../src/ai/tool-calls.js';
import { normalizeToolArguments } from '../src/ai/tool-arguments.js';
import { applyTaskShortcuts } from '../src/ai/action-context.js';

const viewer = { userId: 17, role: 'member' as const, isStaff: true };
const context = { now: new Date('2026-09-29T12:00:00Z'), timeZone: 'Asia/Yakutsk', userId: 17, userName: 'Антон' };
const prompt = 'Создай задачу «Созвон с клиентом» на меня со сроком в пятницу';
beforeEach(() => { chat.mockReset(); runTool.mockReset(); });

describe('task proposals from a text-only gateway', () => {
  it('decodes the actual XML format, resolves me and Friday BEFORE confirmation, without writing', async () => {
    const parsed = parseTextToolCalls('<tool_call><function=create_record><parameter=objectTypeKey>task</parameter><parameter=title>Созвон с клиентом</parameter><parameter=data>{"priority":2}</parameter><parameter=assigneeIds>[107]</parameter><parameter=dueAt>2023-10-27T00:00:00Z</parameter></function></tool_call>');
    chat.mockResolvedValue({ text: '', toolCalls: parsed.calls.map(c => ({ ...c, id: 'call' })) });
    runTool.mockResolvedValue({ users: [{ id: 17, name: 'Антон', login: 'admin' }] });
    const result = await runAiAgent(prompt, viewer, { context });
    expect(result.actions?.[0]).toMatchObject({ version: 1, args: { data: { priority: 2 }, assigneeIds: [17], dueAt: '2026-10-02T14:59:00.000Z' } });
    expect(result.actions?.[0]?.details).toContain('Антон');
    expect(result.actions?.[0]?.details).toContain('2 октября 2026');
    expect(result.actions?.[0]?.details).toContain('23:59');
    expect(chat.mock.calls[0][0].messages[0].content).toContain('id=17');
    expect(chat.mock.calls[0][0].messages[0].content).toContain('2026');
    expect(runTool.mock.calls.map(c => c[0])).toEqual(['list_users']);
  });
  it('asks for missing deadline/assignee instead of proposing a broken action', async () => {
    chat.mockResolvedValue({ toolCalls: [{ id: 'c', name: 'create_record', arguments: { objectTypeKey: 'task', title: 'Звонок' } }] });
    const result = await runAiAgent('Создай задачу Звонок', viewer, { context });
    expect(result.actions).toBeUndefined();
    expect(result.text).toContain('Уточните');
    expect(runTool).not.toHaveBeenCalled();
  });
  it('handles timezone day boundaries and year rollover', () => {
    const ctx = { ...context, now: new Date('2026-12-31T20:00:00Z') };
    expect(applyTaskShortcuts({ objectTypeKey: 'task' }, prompt, ctx).dueAt).toBe('2027-01-01T14:59:00.000Z');
  });
  it('does not override a specific time, quoted title, negation or multiple assignees', () => {
    const args = { objectTypeKey: 'task', assigneeIds: [7, 17], dueAt: '2026-10-02T01:00:00Z' };
    expect(applyTaskShortcuts(args, 'Создай «На меня» не на меня со сроком в пятницу в 10:00', context)).toEqual(args);
    expect(applyTaskShortcuts(args, 'Создай на меня и Ивана', context)).toEqual(args);
  });
  it('decodes nested known fields, preserves string identifiers and dynamic data, accepts nullable schema', () => {
    expect(normalizeToolArguments({ title: '123', patch: '{"projectId":"42","dueAt":null,"data":{"phone":"00123"}}' }, {
      type: 'object', properties: { title: { type: 'string' }, patch: { type: 'object', properties: {
        projectId: { type: ['integer', 'null'] }, dueAt: { type: ['string', 'null'] }, data: { type: 'object' },
      } } },
    })).toEqual({ title: '123', patch: { projectId: 42, dueAt: null, data: { phone: '00123' } } });
  });
  it('returns a client error for malformed JSON instead of an internal error', () => {
    expect(() => normalizeToolArguments('[wrong]', { type: 'array' }, 'assigneeIds')).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => normalizeToolArguments('{}', { type: 'array' }, 'assigneeIds')).toThrow(expect.objectContaining({ status: 400 }));
  });
});
