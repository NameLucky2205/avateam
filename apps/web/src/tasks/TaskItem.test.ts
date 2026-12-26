// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import TaskItem from './TaskItem.vue';
import type { TaskRow } from './task-meta';

let app: App | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; host = undefined; });

describe('TaskItem WCAG targets & typography', () => {
  it('держит заголовок >= 24px (min-h-6), текст чипов >= 12px и обрабатывает клики', async () => {
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    const task: TaskRow = {
      id: 42,
      title: 'Проверить доступность',
      createdAt: '2026-12-10T10:00:00Z',
      dueAt: '2026-12-20T12:00:00Z',
      statusKey: 'in_progress',
      statusName: 'В работе',
      statusColor: '#005fa3',
      assignees: [
        { id: 1, name: 'Анна Петрова', role: 'assignee' },
        { id: 2, name: 'Иван Сидоров', role: 'assignee' },
      ],
      data: {
        priority: 1,
        tags: ['qa'],
        checklist: [{ text: 'Пункт', done: true }],
      },
    };
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      setup: () => () => h(TaskItem, {
        task,
        done: false,
        dueChip: { label: 'завтра', overdue: false },
        onOpen,
        onToggle,
      }),
    });
    app.mount(host);
    await nextTick();

    const titleBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Проверить доступность'))!;
    expect(titleBtn.className).toContain('min-h-6');
    expect(host.innerHTML).not.toMatch(/text-\[1[01]px\]/);

    titleBtn.click();
    expect(onOpen).toHaveBeenCalledOnce();
    host.querySelector<HTMLButtonElement>('[aria-label="Выполнить"]')!.click();
    expect(onToggle).toHaveBeenCalledOnce();
  });
});
