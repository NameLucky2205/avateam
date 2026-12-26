// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import TaskDetailSheet from './TaskDetailSheet.vue';

const { record, entered, left } = vi.hoisted(() => ({ record: vi.fn(), entered: vi.fn(), left: vi.fn() }));
vi.mock('../api', () => ({ api: { record, users: vi.fn().mockResolvedValue([]) } }));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref(null) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../records/PersonPickMenu.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/ui/sheet', async () => {
  const { defineComponent, h } = await import('vue');
  // Закрытый Sheet сохраняет тело: как во время анимации ухода. Присутствие
  // должно завершаться по open, даже когда карточка ещё смонтирована.
  const slot = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) });
  return {
    Sheet: slot, SheetHeader: slot, SheetTitle: slot,
    SheetContent: defineComponent({ setup: (_, { slots }) => () => h('div', { 'data-sheet-content': '' }, slots.default?.()) }),
  };
});
vi.mock('../records/RecordPresence.vue', async () => {
  const { defineComponent, h, onMounted, onUnmounted } = await import('vue');
  return { default: defineComponent({
    props: { recordId: { type: Number, required: true } },
    setup(props) {
      const id = props.recordId;
      onMounted(() => entered(id)); onUnmounted(() => left(id));
      return () => h('div', { 'data-presence-record': props.recordId });
    },
  }) };
});
import { currentUser } from '../auth';

const task = (id: number, rights?: Record<string, unknown>) => ({
  id, title: `Задача ${id}`, data: {}, assignees: [], actions: [], statusKey: 'new', dueAt: null, rights,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await new Promise((done) => setTimeout(done, 0)); await nextTick(); };
function mount() {
  const open = ref(true); const taskId = ref<number | null>(60995);
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ setup: () => () => h(TaskDetailSheet, { open: open.value, taskId: taskId.value, statuses: [] }) });
  app.mount(host);
  return { open, taskId };
}
const shownId = () => host?.querySelector('[data-presence-record]')?.getAttribute('data-presence-record') ?? null;
beforeEach(() => {
  vi.clearAllMocks(); record.mockReset().mockImplementation(async (id: number) => task(id));
  currentUser.value = { id: 1, role: 'member', name: 'Сотрудник', login: 'staff', isStaff: true };
});
afterEach(() => { app?.unmount(); app = undefined; host?.remove(); host = undefined; });

describe('присутствие в карточке раздела Задачи', () => {
  it('регистрирует просмотр только после загрузки нужной задачи', async () => {
    const pending = deferred<ReturnType<typeof task>>(); record.mockReturnValueOnce(pending.promise);
    mount(); expect(shownId()).toBeNull(); expect(entered).not.toHaveBeenCalled();
    pending.resolve(task(60995)); await flush();
    expect(shownId()).toBe('60995'); expect(entered).toHaveBeenCalledWith(60995);
  });

  it('при закрытии сразу завершает просмотр, пока Sheet ещё сохраняет карточку', async () => {
    const { open } = mount(); await flush();
    expect(shownId()).toBe('60995');
    open.value = false; await nextTick();
    expect(host?.querySelector('[data-sheet-content]')).not.toBeNull();
    expect(host?.querySelector('input')?.value).toBe('Задача 60995');
    expect(shownId()).toBeNull(); expect(left).toHaveBeenCalledWith(60995);
  });

  it('при открытии другой задачи прежний визит не возвращается во время загрузки', async () => {
    const { open, taskId } = mount(); await flush();
    open.value = false; await nextTick();
    const pending = deferred<ReturnType<typeof task>>(); record.mockReturnValueOnce(pending.promise);
    taskId.value = 60996; open.value = true; await nextTick();
    expect(shownId()).toBeNull(); expect(entered).toHaveBeenCalledTimes(1);
    pending.resolve(task(60996)); await flush();
    expect(shownId()).toBe('60996');
    expect(entered.mock.calls.map(([id]) => id)).toEqual([60995, 60996]);
  });

  it('не регистрирует просмотр несовпавшего номера в ответе сервера', async () => {
    record.mockResolvedValueOnce(task(123)); mount(); await flush();
    expect(shownId()).toBeNull(); expect(entered).not.toHaveBeenCalled();
  });

  it('сотруднику с доступом только на чтение оставляет присутствие', async () => {
    record.mockResolvedValueOnce(task(60995, { edit: false, changeStatus: false, comment: false, addMembers: false }));
    mount(); await flush();
    expect(host?.querySelector('input')?.readOnly).toBe(true);
    expect(shownId()).toBe('60995');
  });

  it.each(['external', 'signed-out'])('не запускает присутствие для %s', async (kind) => {
    currentUser.value = kind === 'signed-out' ? null : { id: 2, role: 'member', name: 'Клиент', login: 'client', isStaff: false };
    mount(); await flush();
    expect(shownId()).toBeNull(); expect(entered).not.toHaveBeenCalled();
  });
});
