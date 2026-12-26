// MCP list_user_activity: права и разбор аргументов — до обращения к базе,
// поэтому тест работает без неё. Настоящий SQL — в user-activity-journal.integration.test.ts.
import { describe, expect, it } from 'vitest';
import { findTool, InvalidToolArgs, type McpTool } from '../mcp/tools.js';
import { decodeJournalCursor, encodeJournalCursor } from '../user-activity-journal.js';

const ADMIN = { userId: 174, role: 'admin' as const, isStaff: true };
const MEMBER = { userId: 175, role: 'member' as const, isStaff: true };

function tool(name: string): McpTool {
  const found = findTool(name);
  if (!found) throw new Error(`Инструмент ${name} не зарегистрирован`);
  return found;
}

describe('list_user_activity объявлен', () => {
  it('есть, закрыт для лишних полей, описан по-русски', () => {
    const t = tool('list_user_activity');
    expect(t.inputSchema.additionalProperties).toBe(false);
    expect(t.inputSchema.required).toBeUndefined();
    expect(t.description).toContain('только администратору');
    expect(Object.keys(t.inputSchema.properties)).toEqual(['userId', 'from', 'to', 'types', 'summary', 'limit', 'cursor']);
  });
});

describe('list_user_activity: права', () => {
  it('участнику — 403 ещё до базы', async () => {
    await expect(tool('list_user_activity').handler({}, MEMBER)).rejects.toMatchObject({ status: 403 });
  });
});

describe('list_user_activity: разбор аргументов', () => {
  const bad: Array<[string, Record<string, unknown>]> = [
    ['мусор в userId', { userId: 'Сидоров' }],
    ['отрицательный id', { userId: -1 }],
    ['не дата', { from: 'вчера' }],
    ['конец раньше начала', { from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' }],
    ['пустой период', { from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }],
    ['период больше года', { from: '2025-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }],
    ['неизвестный вид', { types: ['sql'] }],
    ['пустой список видов', { types: [] }],
    ['вид строкой', { types: 'login' }],
    ['summary строкой', { summary: 'true' }],
    ['limit ноль', { limit: 0 }],
    ['чужой курсор', { cursor: 'abc' }],
  ];
  it.each(bad)('%s → ошибка аргументов', async (_name, args) => {
    await expect(tool('list_user_activity').handler(args, ADMIN)).rejects.toBeInstanceOf(InvalidToolArgs);
  });
  it('аргументы — объект', async () => {
    await expect(tool('list_user_activity').handler([], ADMIN)).rejects.toBeInstanceOf(InvalidToolArgs);
  });
});

describe('курсор журнала', () => {
  it('туда и обратно без потерь, мусор — null', () => {
    const c = { at: '2026-12-01T03:04:05.123456Z', id: 'visit:42' };
    expect(decodeJournalCursor(encodeJournalCursor(c))).toEqual(c);
    expect(decodeJournalCursor('')).toBeNull();
    expect(decodeJournalCursor(Buffer.from('["x","visit:1"]').toString('base64url'))).toBeNull();
    expect(decodeJournalCursor(Buffer.from('["2026-12-01T00:00:00Z","drop table"]').toString('base64url'))).toBeNull();
    expect(decodeJournalCursor(Buffer.from('{"at":1}').toString('base64url'))).toBeNull();
  });
});
