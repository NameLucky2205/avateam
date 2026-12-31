import { describe, expect, it } from 'vitest';
import { chatToolOutput, MAX_CHAT_TOOL_RESULT_CHARS } from '../src/ai/chat-tool-output.js';

describe('результаты инструментов в контексте чата', () => {
  it('считает доски по проектам, не передавая модели сотни колонок', () => {
    const boards = Array.from({ length: 72 }, (_, i) => ({
      id: i + 1,
      name: i === 71 ? 'teamerp' : `Доска ${i + 1}`,
      projectId: i === 71 ? 58887 : Math.floor(i / 4) + 1,
      projectName: i === 71 ? 'teamerp' : `Проект ${Math.floor(i / 4) + 1}`,
      cardCount: i,
      columns: Array.from({ length: 10 }, (_, j) => ({ id: j + 1, name: `Колонка ${j + 1}`, stage: 'active' })),
    }));

    const raw = JSON.stringify({ boards, count: boards.length });
    const compact = chatToolOutput('list_boards', { boards, count: boards.length });
    const result = JSON.parse(compact) as {
      count: number; projects: Array<{ projectName: string; boardCount: number; boards: Array<{ name: string }> }>;
    };

    expect(result.count).toBe(72);
    expect(result.projects.find((p) => p.projectName === 'teamerp')).toMatchObject({
      boardCount: 1, boards: [{ name: 'teamerp' }],
    });
    expect(compact.length).toBeLessThan(MAX_CHAT_TOOL_RESULT_CHARS);
    expect(compact.length).toBeLessThan(raw.length / 3);
  });

  it('для одной доски сохраняет названия колонок', () => {
    const result = JSON.parse(chatToolOutput('list_boards', { boards: [{
      id: 106, name: 'teamerp', projectId: 58887, projectName: 'teamerp',
      columns: [{ id: 1, name: 'В работе', stage: 'active', statusKey: 'in_progress' }],
    }] })) as { projects: Array<{ boards: Array<{ columns: Array<{ name: string }> }> }> };
    expect(result.projects[0]?.boards[0]?.columns[0]?.name).toBe('В работе');
  });

  it('большой список карточек оставляет точные счётчики и помечает выборку', () => {
    const cards = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, title: `Задача ${i}`, columnId: i < 60 ? 1 : 2 }));
    const result = JSON.parse(chatToolOutput('board_cards', { boardId: 3, cards, count: 100 })) as {
      count: number; cards: unknown[]; columnCounts: Array<{ columnId: string; count: number }>; truncated: boolean;
    };
    expect(result.count).toBe(100);
    expect(result.cards).toHaveLength(25);
    expect(result.columnCounts).toEqual([{ columnId: '1', count: 60 }, { columnId: '2', count: 40 }]);
    expect(result.truncated).toBe(true);
  });

  it('компактно форматирует вывод run_analysis и сжимает длинные логи, сохраняя result', () => {
    const compact = chatToolOutput('run_analysis', {
      result: { total: 42 },
      logs: Array.from({ length: 100 }, (_, i) => `Строка лога ${i} ` + 'x'.repeat(120)),
      stats: { callsCount: 2, durationMs: 15 },
    });
    const parsed = JSON.parse(compact) as {
      result: { total: number };
      logs: string[];
      logsTruncated?: boolean;
      stats: { callsCount: number; durationMs: number };
    };
    expect(parsed.result).toEqual({ total: 42 });
    expect(parsed.logsTruncated).toBe(true);
    expect(parsed.logs.length).toBeLessThanOrEqual(10);
    expect(parsed.stats).toEqual({ callsCount: 2, durationMs: 15 });
  });
});
