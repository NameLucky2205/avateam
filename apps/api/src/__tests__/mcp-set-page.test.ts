// Описание записи через MCP: инструмент set_page.
//
// Описание задачи лежит отдельной страницей (record_pages) и ставилось только
// через PUT /api/records/:id/page. У агента такого инструмента не было вовсе:
// create_record и update_record принимают лишь title и data — поэтому задачи
// 60180–60186 и остались с одним заголовком. Инструмент закрывает эту дыру.
//
// Здесь проверяется разбор недоверенных аргументов и то, что оформление
// названо в описаниях инструментов: и то и другое идёт до обращения к базе,
// поэтому тест работает без неё (см. CLAUDE.md).
import { describe, it, expect } from 'vitest';

import { findTool, InvalidToolArgs, type McpTool } from '../mcp/tools.js';

const VIEWER = { userId: 158, role: 'member' as const, isStaff: true };

function tool(name: string): McpTool {
  const found = findTool(name);
  if (!found) throw new Error(`Инструмент ${name} не зарегистрирован`);
  return found;
}

describe('set_page: описание инструмента', () => {
  it('объявлен и требует запись и содержимое', () => {
    expect(tool('set_page').inputSchema.required).toEqual(['recordId', 'content']);
  });

  it('не принимает лишних полей — иначе опечатка тихо потеряет описание', () => {
    expect(tool('set_page').inputSchema.additionalProperties).toBe(false);
  });

  it('называет структуру описания, а не просто «HTML»', () => {
    const { description } = tool('set_page');
    for (const part of ['Шаги', 'Ожидалось', 'Фактически', 'Улики', 'Источник']) {
      expect(description).toContain(part);
    }
  });
});

describe('set_page: разбор аргументов', () => {
  it('без recordId — ошибка аргументов', async () => {
    await expect(tool('set_page').handler({ content: '<p>текст</p>' }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('пустое описание отвергается, а не сохраняется пустым', async () => {
    await expect(tool('set_page').handler({ recordId: 1, content: '   ' }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('нечисловой recordId отвергается', async () => {
    await expect(tool('set_page').handler({ recordId: 'abc', content: '<p>т</p>' }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
  });
});

describe('create_record: правила оформления видны в самом инструменте', () => {
  it('описание требует приоритет, теги и описание страницей', () => {
    const { description } = tool('create_record');
    expect(description).toContain('priority');
    expect(description).toContain('tags');
    expect(description).toContain('set_page');
    expect(description).toContain('formattingTodo');
  });
});
