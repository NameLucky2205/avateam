// @vitest-environment happy-dom
// Карточка задачи из раздела «Задачи»: завершение при открытом блокере — с тем
// же вопросом, что на доске «Разработки». Раньше закрывала молча.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import TaskDetailSheet from './TaskDetailSheet.vue';

const mocks = vi.hoisted(() => ({ record: vi.fn(), setStatus: vi.fn(), recordLinks: vi.fn() }));
vi.mock('../api', () => ({
  api: { record: mocks.record, setStatus: mocks.setStatus, recordLinks: mocks.recordLinks, users: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { currentUser: ref({ id: 1, role: 'member', isStaff: true }), token: ref('test') };
});
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../records/PersonPickMenu.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPresence.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/ui/sheet', async () => {
  const { defineComponent, h: render } = await import('vue');
  const slot = defineComponent({ setup: (_, { slots }) => () => render('div', slots.default?.()) });
  return { Sheet: slot, SheetHeader: slot, SheetTitle: slot, SheetContent: slot };
});

const statuses = [
  { key: 'new', name: 'Новая', color: '#888', active: true, is_initial: true },
  { key: 'done', name: 'Выполнена', color: '#080', active: false, is_initial: false },
];
const task = { id: 70001, title: 'Отчёт', data: {}, assignees: [], actions: [], statusKey: 'new', dueAt: null };
let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((done) => setTimeout(done, 0));
    await nextTick();
  }
};
const finish = () => host!.querySelector<HTMLButtonElement>('button.rounded-full')!;
const dialogText = () => document.querySelector('[data-test="blocked-drop-dialog"]')?.textContent ?? '';

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.record.mockResolvedValue(task);
  mocks.setStatus.mockResolvedValue({ ...task, statusKey: 'done' });
  mocks.recordLinks.mockResolvedValue([{ kind: 'depends', dir: 'out', otherId: 8, otherTitle: 'Сборка', otherOpen: true }]);
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(TaskDetailSheet, { open: true, taskId: 70001, statuses }) });
  app.mount(host);
  await flush();
});
afterEach(() => { app?.unmount(); host?.remove(); });

describe('завершение заблокированной задачи из раздела «Задачи»', () => {
  it('спрашивает про блокер; отказ статус не меняет, согласие — меняет', async () => {
    finish().click();
    await flush();
    expect(mocks.recordLinks).toHaveBeenCalledWith(70001);
    expect(dialogText()).toContain('Ждёт AVA-8');
    expect(mocks.setStatus).not.toHaveBeenCalled();
    document.querySelector<HTMLButtonElement>('[data-test="blocked-drop-cancel"]')!.click();
    await flush();
    expect(mocks.setStatus).not.toHaveBeenCalled();

    finish().click();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="blocked-drop-confirm"]')!.click();
    await flush();
    expect(mocks.setStatus).toHaveBeenCalledExactlyOnceWith(70001, 'done', undefined, { closeChildren: undefined });
  });

  it('задачу без открытого блокера завершает сразу', async () => {
    mocks.recordLinks.mockResolvedValue([]);
    finish().click();
    await flush();
    expect(dialogText()).not.toContain('Ждёт');
    expect(mocks.setStatus).toHaveBeenCalledTimes(1);
  });
});
