import { describe, it, expect } from 'vitest';
import { toolCallResult } from '../mcp/routes.js';

// MCP требует, чтобы structuredContent был объектом. list_object_types отдавал
// массив как есть, и клиент (Claude Code) отбрасывал ответ целиком:
// «expected record, received array» — инструмент был неработоспособен.

describe('toolCallResult', () => {
  it('объект кладёт в structuredContent как есть', () => {
    const out = toolCallResult({ count: 2 });
    expect(out.structuredContent).toEqual({ count: 2 });
    expect(JSON.parse(out.content[0]!.text)).toEqual({ count: 2 });
  });

  it('массив оборачивает в объект, текст оставляет прежним', () => {
    const out = toolCallResult([{ key: 'task' }]);
    expect(out.structuredContent).toEqual({ result: [{ key: 'task' }] });
    expect(JSON.parse(out.content[0]!.text)).toEqual([{ key: 'task' }]);
  });

  it('скаляр и null тоже оборачивает', () => {
    expect(toolCallResult(null).structuredContent).toEqual({ result: null });
    expect(toolCallResult(5).structuredContent).toEqual({ result: 5 });
  });
});
