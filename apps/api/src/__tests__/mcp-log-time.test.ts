// Учёт времени агентом: инструмент log_time.
//
// Задачи в «Разработке» решают агенты, но их часы нигде не значились — в
// карточке было видно только время людей, и посчитать, во что обошлась работа,
// было нельзя. Инструмент даёт агенту записать своё время самому.
//
// Здесь проверяется только разбор недоверенных аргументов: он идёт до любого
// обращения к базе, поэтому тест работает без неё. Права и запись строки
// проверяются на живой базе (см. CLAUDE.md).
import { describe, it, expect } from 'vitest';

import { findTool, InvalidToolArgs, type McpTool } from '../mcp/tools.js';

const VIEWER = { userId: 158, role: 'member' as const, isStaff: true };

/** Инструмент обязан существовать — иначе тест ниже проверял бы пустоту. */
function logTime(): McpTool {
  const tool = findTool('log_time');
  if (!tool) throw new Error('Инструмент log_time не зарегистрирован');
  return tool;
}

async function callWith(args: unknown): Promise<unknown> {
  return logTime().handler(args, VIEWER);
}

describe('log_time: описание инструмента', () => {
  it('объявлен и требует запись и минуты', () => {
    const tool = logTime();
    expect(tool.inputSchema.required).toEqual(['recordId', 'minutes']);
    expect(tool.inputSchema.additionalProperties).toBe(false);
  });
});

describe('log_time: разбор аргументов', () => {
  it('отвергает не-объект', async () => {
    await expect(callWith('30')).rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('требует id записи', async () => {
    await expect(callWith({ minutes: 30 })).rejects.toBeInstanceOf(InvalidToolArgs);
    await expect(callWith({ recordId: 0, minutes: 30 })).rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('отвергает ноль, отрицательные и дробные минуты', async () => {
    for (const minutes of [0, -30, 1.5]) {
      await expect(callWith({ recordId: 1, minutes })).rejects.toBeInstanceOf(InvalidToolArgs);
    }
  });

  it('отвергает больше недели за один заход: это опечатка, а не работа', async () => {
    await expect(callWith({ recordId: 1, minutes: 7 * 24 * 60 + 1 }))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('отвергает дату не в виде ГГГГ-ММ-ДД', async () => {
    for (const spentOn of ['10.09.2026', 'вчера', '2026-9-1']) {
      await expect(callWith({ recordId: 1, minutes: 30, spentOn }))
        .rejects.toBeInstanceOf(InvalidToolArgs);
    }
  });

  it('называет поле, в котором ошибка, — агенту нужно знать, что чинить', async () => {
    await expect(callWith({ recordId: 1, minutes: -1 })).rejects.toThrow(/minutes/);
    await expect(callWith({ recordId: 1, minutes: 30, spentOn: 'вчера' })).rejects.toThrow(/spentOn/);
  });
});
