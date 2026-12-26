// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import TaskDetailSheet from './TaskDetailSheet.vue';

const { recordMock, updateRecordMock } = vi.hoisted(() => ({
  recordMock: vi.fn(),
  updateRecordMock: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    record: recordMock,
    updateRecord: updateRecordMock,
    users: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref(null) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../records/PersonPickMenu.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPresence.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/ui/sheet', async () => {
  const { defineComponent, h: render } = await import('vue');
  const slot = defineComponent({ setup: (_, { slots }) => () => render('div', slots.default?.()) });
  return { Sheet: slot, SheetHeader: slot, SheetTitle: slot, SheetContent: slot };
});

import { currentUser } from '../auth';

const makeTask = (dueAt: string | null = '2026-12-11T14:59:00.000Z') => ({
  id: 70001,
  title: 'Тестовая задача',
  data: {},
  assignees: [],
  actions: [],
  statusKey: 'new',
  dueAt,
});

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async () => {
  await new Promise((done) => setTimeout(done, 0));
  await nextTick();
  await new Promise((done) => setTimeout(done, 0));
  await nextTick();
};

function mountSheet() {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    setup: () => () => h(TaskDetailSheet, { open: true, taskId: 70001, statuses: [] }),
  });
  app.mount(host);
}

beforeEach(() => {
  vi.clearAllMocks();
  currentUser.value = { id: 1, role: 'member', name: 'Тест', login: 'test', isStaff: true };
  recordMock.mockResolvedValue(makeTask());
  updateRecordMock.mockResolvedValue(makeTask());
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('TaskDetailSheet: срок без времени отправляется голой датой YYYY-MM-DD (GitLab #328)', () => {
  it('выбор даты в <input type="date"> отправляет YYYY-MM-DD (никогда 12:00 UTC) и игнорирует частичный год', async () => {
    mountSheet();
    await flush();

    const dateInput = host!.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(dateInput).not.toBeNull();

    dateInput.value = '0002-12-15';
    dateInput.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(updateRecordMock).not.toHaveBeenCalled();

    dateInput.value = '2026-12-15';
    dateInput.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(updateRecordMock).toHaveBeenCalledWith(70001, { dueAt: '2026-12-15' });
  });

  it('кнопки «Сегодня» и «Завтра» отправляют голую дату YYYY-MM-DD (не 12:00 UTC)', async () => {
    mountSheet();
    await flush();

    const buttons = [...host!.querySelectorAll<HTMLButtonElement>('button')];
    const todayBtn = buttons.find((b) => b.textContent?.trim() === 'Сегодня')!;
    const tomorrowBtn = buttons.find((b) => b.textContent?.trim() === 'Завтра')!;

    const pad = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    const expectedToday = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const tom = new Date(now);
    tom.setDate(tom.getDate() + 1);
    const expectedTomorrow = `${tom.getFullYear()}-${pad(tom.getMonth() + 1)}-${pad(tom.getDate())}`;

    todayBtn.click();
    await flush();
    expect(updateRecordMock).toHaveBeenCalledWith(70001, { dueAt: expectedToday });

    tomorrowBtn.click();
    await flush();
    expect(updateRecordMock).toHaveBeenCalledWith(70001, { dueAt: expectedTomorrow });
  });
});
