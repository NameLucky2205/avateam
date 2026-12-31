// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import DevMilestones from './DevMilestones.vue';
import type { Board, BoardCard } from '../api';

/**
 * Экран доски «Вехи» (жучок №245): веха раскрывается списком задач, а новая
 * задача пишется прямо в строку вехи — подзадачей вехи, в первую колонку.
 */
const { recordChildren, createRecord, move, error, info } = vi.hoisted(() => ({
  recordChildren: vi.fn(), createRecord: vi.fn(), move: vi.fn(), error: vi.fn(), info: vi.fn(),
}));
vi.mock('../api', () => ({ api: { recordChildren, createRecord, boards: { move } } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error, info } }));

const board = {
  id: 7, name: 'Вехи продукта', kind: 'milestones', closedAt: null,
  columns: [{ id: 13, name: 'Бэклог' }, { id: 14, name: 'В работе' }],
} as unknown as Board;

const milestone = {
  id: 101, parentId: null, columnId: 13, rank: 1, title: 'В2 - OSINT v1.0', statusActive: true,
  statusName: 'Новая', dueAt: '2026-12-05T14:59:00Z', subtasks: 3, subtasksDone: 1,
} as unknown as BoardCard;

let app: App;
let host: HTMLDivElement;
let opened: number[];
let changed: number;
const flush = async () => { for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  opened = [];
  changed = 0;
  recordChildren.mockReset().mockResolvedValue([
    { id: 104, title: 'Подключение к API утечек', statusName: 'Выполнена', statusActive: false, assignees: [] },
  ]);
  createRecord.mockReset().mockResolvedValue({ id: 200 });
  move.mockReset().mockResolvedValue({ statusChanged: false });
  app = createApp({
    render: () => h(DevMilestones, {
      board, cards: [milestone], state: 'ready',
      onOpenRecord: (id: number) => opened.push(id),
      onChanged: () => { changed += 1; },
    }),
  });
  app.mount(host);
});

afterEach(() => { app.unmount(); host.remove(); });

describe('экран вех', () => {
  it('показывает ход вехи и доски', async () => {
    await flush();
    expect(host.textContent).toContain('Вехи: 0 из 1 закрыты');
    expect(host.textContent).toContain('1 из 3 · 33 %');
  });

  it('раскрывает задачи вехи и открывает задачу по щелчку', async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Показать задачи вехи"]')!.click();
    await flush();
    expect(recordChildren).toHaveBeenCalledWith(101);
    const task = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Подключение к API утечек'))!;
    task.click();
    expect(opened).toEqual([104]);
  });

  it('новая задача — подзадача вехи «Разработки» со сроком вехи, в первой колонке доски', async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Показать задачи вехи"]')!.click();
    await flush();
    const input = host.querySelector<HTMLInputElement>('input[aria-label^="Новая задача в веху"]')!;
    input.value = 'Проверка утечек по почте';
    input.dispatchEvent(new Event('input'));
    input.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(createRecord).toHaveBeenCalledWith({
      objectTypeKey: 'task', title: 'Проверка утечек по почте', parentId: 101,
      assigneeIds: [], data: { _dev: true }, dueAt: '2026-12-05T14:59:00Z',
    });
    expect(move).toHaveBeenCalledWith(200, 13);
    expect(recordChildren).toHaveBeenCalledTimes(2);
    expect(changed).toBe(1);
    expect(input.value).toBe('');
  });

  it('пустую строку не отправляет', async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Показать задачи вехи"]')!.click();
    await flush();
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(createRecord).not.toHaveBeenCalled();
  });

  it('#757: скрытая фильтром родительская веха не превращает её подзадачу на доске в самостоятельную веху', async () => {
    app.unmount();
    const subtask = {
      id: 102, parentId: 101, columnId: 13, rank: 2, title: 'Бета', statusActive: true,
      statusName: 'Новая', dueAt: null, subtasks: 0, subtasksDone: 0,
    } as unknown as BoardCard;
    app = createApp({
      render: () => h(DevMilestones, {
        board,
        cards: [subtask],
        allCards: [milestone, subtask],
        state: 'ready',
        onOpenRecord: (id: number) => opened.push(id),
        onChanged: () => { changed += 1; },
      }),
    });
    app.mount(host);
    await flush();

    expect(host.textContent).not.toContain('Бета');
    expect(host.textContent).not.toContain('Вехи:');
    expect(host.textContent).toContain('Под этот отбор ничего не подходит.');
  });
});
