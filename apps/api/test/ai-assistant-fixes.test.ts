import { beforeEach, describe, expect, it, vi } from 'vitest';
const { chat, runTool } = vi.hoisted(() => ({ chat: vi.fn(), runTool: vi.fn() }));
vi.mock('../src/ai/provider.js', async original => ({ ...await original<object>(), getAiProvider: () => ({ chat }) }));
vi.mock('../src/ai/chat-tools.js', async original => ({ ...await original<object>(), runChatTool: runTool }));
vi.mock('../src/ai/assistant-invoke.js', async original => ({ ...await original<object>(), invokeAssistantTool: (name: string, args: Record<string, unknown>, viewer: unknown) => runTool(name, args, viewer) }));

import { runAiAgent } from '../src/ai/agents.js';
import { chatToolOutput } from '../src/ai/chat-tool-output.js';
import type { ChatMessage } from '../src/ai/provider.js';

const viewer = { userId: 17, role: 'member' as const, isStaff: true };
const context = { now: new Date('2026-12-30T03:00:00Z'), timeZone: 'Asia/Yakutsk', userId: 17, userName: 'Антон' };
const dueAt = '2026-12-31T14:59:00.000Z';

function task(title: string, assigneeIds: number[], extra: Record<string, unknown> = {}) {
  return { objectTypeKey: 'task', title, assigneeIds, dueAt, ...extra };
}

beforeEach(() => {
  chat.mockReset();
  runTool.mockReset();
  runTool.mockResolvedValue({ users: [
    { id: 17, name: 'Антон', login: 'admin' },
    { id: 23, name: 'Иван', login: 'ivan' },
  ] });
});

describe('исправления ассистента (#786)', () => {
  it('#619 не переписывает исполнителя при нескольких задачах и упоминании «на меня» в тексте', async () => {
    chat.mockResolvedValue({ toolCalls: [
      { id: 'a', name: 'create_record', arguments: task('Отчёт', [23]) },
      { id: 'b', name: 'create_record', arguments: task('Письмо', [23]) },
    ] });
    const several = await runAiAgent('Создай задачу Отчёт на Ивана и задачу Письмо на меня', viewer, { context });
    expect(several.actions?.map((a) => a.args.assigneeIds)).toEqual([[23], [23]]);

    chat.mockResolvedValue({ toolCalls: [
      { id: 'c', name: 'create_record', arguments: task('Разобрать обращение', [23]) },
    ] });
    const complaint = await runAiAgent('Создай задачу для Ивана: проверить жалобу клиента на меня', viewer, { context });
    expect(complaint.actions?.[0]?.args.assigneeIds).toEqual([23]);

    const mine = await runAiAgent('Создай задачу «Разобрать обращение» на меня', viewer, { context });
    expect(mine.actions?.[0]?.args.assigneeIds).toEqual([17]);
  });

  it('#620 передаёт модели встроенные доски статьи базы знаний', () => {
    const out = JSON.parse(chatToolOutput('wiki_get', {
      id: 5, title: 'Регламент', space: 'wiki',
      blocks: [
        { type: 'text', html: '<p>Порядок работы</p>' },
        {
          type: 'board', boardId: 9, name: 'Спринт', closedAt: null, view: 'columns',
          summary: { total: 2 },
          columns: [{ name: 'В работе', cards: [{ id: 31, seq: 1, title: 'Исправить вход' }] }],
        },
      ],
    })) as Record<string, unknown>;
    expect(out.content).toBe('Порядок работы');
    expect(out.boards).toEqual([{
      boardId: 9, name: 'Спринт', view: 'columns', summary: { total: 2 },
      columns: [{ name: 'В работе', count: 1, cards: [{ id: 31, title: 'Исправить вход' }] }],
    }]);
  });

  it('#621 сохраняет исполнителей, сроки и приоритеты карточек доски', () => {
    const out = JSON.parse(chatToolOutput('board_cards', {
      boardId: 3,
      cards: [{
        id: 31, title: 'Исправить вход', columnId: 2, statusKey: 'in_progress',
        assignees: [{ id: 23, name: 'Иван', role: 'owner' }],
        dueAt, priority: 1, severity: 'P1',
      }],
    }, 'Asia/Yakutsk')) as { cards: Array<Record<string, unknown>> };
    expect(out.cards[0]).toMatchObject({
      id: 31,
      assignees: [{ id: 23, name: 'Иван' }],
      dueAt: '31.12.2026 23:59',
      priority: 1,
      severity: 'P1',
    });
  });

  it('#622 предлагает баг из шаблона с полями разработки и задачу с числовым templateId', async () => {
    chat.mockResolvedValue({ toolCalls: [{
      id: 'bug', name: 'create_record',
      arguments: task('Не работает вход', [23], {
        templateId: 'bug', severity: 'P1', component: 'web', environment: 'prod', discipline: 'frontend',
        data: { steps: 'Открыть форму входа', expected: 'Вход выполнен' },
      }),
    }] });
    const bug = await runAiAgent('Заведи баг', viewer, { context });
    expect(bug.actions?.[0]?.args).toMatchObject({
      templateId: 'bug',
      data: {
        steps: 'Открыть форму входа', expected: 'Вход выполнен',
        severity: 'P1', component: 'web', environment: 'prod', discipline: 'frontend',
      },
    });

    chat.mockResolvedValue({ toolCalls: [{
      id: 'tpl', name: 'create_record', arguments: task('По шаблону', [23], { templateId: 4 }),
    }] });
    const templated = await runAiAgent('Создай задачу по шаблону', viewer, { context });
    expect(templated.actions?.[0]?.args.templateId).toBe(4);
    expect(runTool.mock.calls.every((c) => c[0] === 'list_users')).toBe(true);
  });

  it('#628 при пустом ответе модели сообщает об этом, а не пишет «Готово.»', async () => {
    chat.mockResolvedValue({ text: '   ' });
    const result = await runAiAgent('Что нового?', viewer, { context });
    expect(result.text).toBe('ИИ вернул пустой ответ. Попробуйте повторить запрос.');
    expect(result.text).not.toContain('Готово');
  });

  it('#629 передаёт модели прошлые действия и их статус', async () => {
    chat.mockResolvedValue({ text: 'Первая задача создана.' });
    await runAiAgent('Что было сделано?', viewer, {
      context,
      history: [{
        role: 'assistant',
        content: 'Проверьте и подтвердите:',
        actions: [
          { tool: 'create_record', title: 'Создать задачу «Отчёт»', executed: true },
          { tool: 'add_comment', title: 'Написать в ленту записи #5', executed: false },
        ],
      }],
    });
    const messages = (chat.mock.calls[0]![0] as { messages: ChatMessage[] }).messages;
    const history = messages.find((m) => m.role === 'assistant')?.content ?? '';
    expect(history).toContain('Проверьте и подтвердите:');
    expect(history).toContain('Создать задачу «Отчёт» — выполнено');
    expect(history).toContain('Написать в ленту записи #5 — ожидает подтверждения, не выполнено');
  });
});
