// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import DevTaskPanel from './DevTaskPanel.vue';

const { record, entered, left } = vi.hoisted(() => ({
  record: vi.fn(), entered: vi.fn(), left: vi.fn(),
}));
vi.mock('../api', () => ({ api: {
  record,
  recordChildren: vi.fn().mockResolvedValue([]), recordAttachments: vi.fn().mockResolvedValue([]),
  recordChanges: vi.fn().mockResolvedValue([]), recordTokens: vi.fn().mockResolvedValue(null),
  recordGit: vi.fn().mockResolvedValue(null), users: vi.fn().mockResolvedValue([]),
  boards: { list: vi.fn().mockResolvedValue([]) },
} }));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref(null) }));
vi.mock('../tags', () => ({ tagStyle: () => ({}) }));
vi.mock('../time/TimeSpentCard.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPageEditor.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPresence.vue', async () => {
  const { defineComponent, h, onMounted, onUnmounted } = await import('vue');
  return { default: defineComponent({
    props: { recordId: { type: Number, required: true } },
    setup(props) {
      const id = props.recordId;
      onMounted(() => entered(id));
      onUnmounted(() => left(id));
      return () => h('div', { 'data-presence-record': props.recordId });
    },
  }) };
});
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import { currentUser } from '../auth';

const task = (id: number, rights?: Record<string, unknown>) => ({
  id, title: `Задача ${id}`, data: {}, actions: [], assignees: [], statusKey: 'new', placements: [], rights,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await new Promise((done) => setTimeout(done, 0)); await nextTick(); };
function mount(id = ref(60995)) {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ setup: () => () => h(DevTaskPanel, { recordId: id.value }) });
  app.mount(host);
  return id;
}
function shownId() { return host?.querySelector('[data-presence-record]')?.getAttribute('data-presence-record') ?? null; }
beforeEach(() => {
  vi.clearAllMocks();
  record.mockReset().mockImplementation(async (id: number) => task(id));
  currentUser.value = { id: 1, role: 'member', name: 'Сотрудник', login: 'staff', isStaff: true };
});
afterEach(() => { app?.unmount(); app = undefined; host?.remove(); host = undefined; });

describe('присутствие в задаче Разработки', () => {
  it('входит в задачу только после её успешной загрузки и выводит присутствие в закреплённой шапке', async () => {
    const pending = deferred<ReturnType<typeof task>>();
    record.mockReturnValueOnce(pending.promise);
    mount();
    expect(shownId()).toBeNull();
    expect(entered).not.toHaveBeenCalled();
    pending.resolve(task(60995)); await flush();
    expect(shownId()).toBe('60995');
    expect(host?.querySelector('header [data-presence-record]')).not.toBeNull();
    expect(entered).toHaveBeenCalledWith(60995);
  });

  it('сотруднику с правом только чтения показывает присутствие и историю', async () => {
    record.mockResolvedValueOnce(task(60995, {
      edit: false, comment: false, changeStatus: false, addChild: false, readOnlyReason: 'Только чтение',
    }));
    mount(); await flush();
    expect(shownId()).toBe('60995');
    expect(host?.textContent).toContain('Только просмотр');
  });

  it.each(['external', 'signed-out'])('не запускает присутствие для %s', async (kind) => {
    currentUser.value = kind === 'signed-out' ? null : {
      id: 2, role: 'member', name: 'Клиент', login: 'client', isStaff: false,
    };
    mount(); await flush();
    expect(shownId()).toBeNull();
    expect(entered).not.toHaveBeenCalled();
  });

  it('при переключении сразу выходит из прежней задачи; ошибка новой не возвращает старое присутствие', async () => {
    const id = mount(); await flush();
    expect(shownId()).toBe('60995');
    const pending = deferred<ReturnType<typeof task>>();
    record.mockReturnValueOnce(pending.promise);
    id.value = 60996; await nextTick();
    expect(shownId()).toBeNull();
    expect(left).toHaveBeenCalledWith(60995);
    pending.reject(new Error('Нет доступа к задаче')); await flush();
    expect(shownId()).toBeNull();
    expect(host?.textContent).toContain('Нет доступа к задаче');
    expect(entered).toHaveBeenCalledTimes(1);
  });

  it('после загрузки другой задачи создаёт присутствие с её номером вместо прежнего', async () => {
    const id = mount(); await flush();
    const pending = deferred<ReturnType<typeof task>>();
    record.mockReturnValueOnce(pending.promise);
    id.value = 60996; await nextTick();
    expect(shownId()).toBeNull();
    expect(left).toHaveBeenCalledWith(60995);
    pending.resolve(task(60996)); await flush();
    expect(shownId()).toBe('60996');
    expect(entered.mock.calls.map(([recordId]) => recordId)).toEqual([60995, 60996]);
  });

  it('запоздавшая загрузка прежней задачи не регистрирует просмотр под номером новой', async () => {
    const old = deferred<ReturnType<typeof task>>();
    const next = deferred<ReturnType<typeof task>>();
    record.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const id = mount();
    id.value = 60996; await nextTick();
    old.resolve(task(60995)); await flush();
    expect(shownId()).toBeNull();
    expect(entered).not.toHaveBeenCalled();
    next.resolve(task(60996)); await flush();
    expect(shownId()).toBe('60996');
    expect(entered).toHaveBeenCalledTimes(1);
    expect(entered).toHaveBeenCalledWith(60996);
  });

  it('не входит в запись, если полученный номер не совпадает с открытой задачей', async () => {
    record.mockResolvedValueOnce(task(123));
    mount(); await flush();
    expect(shownId()).toBeNull();
    expect(entered).not.toHaveBeenCalled();
  });
});
