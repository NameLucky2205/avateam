// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import TaskDetailSheet from './TaskDetailSheet.vue';

const { recordMock, updateRecordMock, toastError, toastSuccess } = vi.hoisted(() => ({
  recordMock: vi.fn(),
  updateRecordMock: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    record: recordMock,
    updateRecord: updateRecordMock,
    users: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref(null) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: toastError, success: toastSuccess } }));
vi.mock('../records/PersonPickMenu.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPresence.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/ui/sheet', async () => {
  const { defineComponent, h: render } = await import('vue');
  const slot = defineComponent({ setup: (_, { slots }) => () => render('div', slots.default?.()) });
  return { Sheet: slot, SheetHeader: slot, SheetTitle: slot, SheetContent: slot };
});

import { currentUser } from '../auth';

const makeTask = (over: Record<string, unknown> = {}) => ({
  id: 70001,
  title: 'Исходное название',
  data: { tags: ['старый'] },
  assignees: [],
  actions: [],
  statusKey: 'new',
  dueAt: '2026-12-11T14:59:00.000Z',
  ...over,
});

let app: App | undefined;
let host: HTMLDivElement | undefined;
const onUpdated = vi.fn();

const flush = async () => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((done) => setTimeout(done, 0));
    await nextTick();
  }
};

function mountSheet() {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    setup: () => () => h(TaskDetailSheet, { open: true, taskId: 70001, statuses: [], onUpdated }),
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

describe('TaskDetailSheet: устойчивость к сбою перечитывания (#694) и сохранение ввода тега (#693)', () => {
  it('сбой GET после успешного PATCH названия не откатывает поле и эмитит updated (#694)', async () => {
    mountSheet();
    await flush();

    updateRecordMock.mockResolvedValueOnce(makeTask({ title: 'Новое название' }));
    recordMock.mockRejectedValueOnce(new Error('GET 503'));

    const titleInput = host!.querySelector<HTMLInputElement>('input[placeholder="Название задачи"]')!;
    titleInput.value = 'Новое название';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    titleInput.dispatchEvent(new Event('blur', { bubbles: true }));
    await flush();

    expect(updateRecordMock).toHaveBeenCalledWith(70001, { title: 'Новое название' });
    expect(titleInput.value).toBe('Новое название');
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('Изменения сохранены, но не удалось обновить карточку'));
  });

  it('сбой GET после успешного PATCH срока не откатывает дату и эмитит updated (#694)', async () => {
    mountSheet();
    await flush();

    updateRecordMock.mockResolvedValueOnce(makeTask({ dueAt: '2026-12-15T14:59:00.000Z' }));
    recordMock.mockRejectedValueOnce(new Error('GET timeout'));

    const dateInput = host!.querySelector<HTMLInputElement>('input[type="date"]')!;
    dateInput.value = '2026-12-15';
    dateInput.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    expect(updateRecordMock).toHaveBeenCalledWith(70001, { dueAt: '2026-12-15' });
    expect(dateInput.value).toBe('2026-12-15');
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('Изменения сохранены, но не удалось обновить карточку'));
  });

  it('при ошибке самого PATCH название и срок откатываются, а updated не эмитится (#694)', async () => {
    mountSheet();
    await flush();

    updateRecordMock.mockRejectedValueOnce(new Error('PATCH 500'));
    const titleInput = host!.querySelector<HTMLInputElement>('input[placeholder="Название задачи"]')!;
    titleInput.value = 'Отклонённое название';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    titleInput.dispatchEvent(new Event('blur', { bubbles: true }));
    await flush();

    expect(titleInput.value).toBe('Исходное название');
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it('ошибка PATCH при добавлении тега сохраняет текст в поле для повтора (#693)', async () => {
    mountSheet();
    await flush();

    updateRecordMock.mockRejectedValueOnce(new Error('HTTP 500'));
    const tagInput = host!.querySelector<HTMLInputElement>('input[placeholder="+ тег"]')!;
    tagInput.value = 'срочно-проверка';
    tagInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    tagInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    await flush();

    expect(updateRecordMock).toHaveBeenCalledWith(70001, { data: { tags: ['старый', 'срочно-проверка'] } });
    expect(tagInput.value).toBe('срочно-проверка');
    expect(tagInput.disabled).toBe(false);
    expect(toastError).toHaveBeenCalledWith('HTTP 500');

    // Повторная отправка того же текста без повторного набора.
    updateRecordMock.mockResolvedValueOnce(makeTask({ data: { tags: ['старый', 'срочно-проверка'] } }));
    recordMock.mockResolvedValueOnce(makeTask({ data: { tags: ['старый', 'срочно-проверка'] } }));
    tagInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    await flush();

    expect(tagInput.value).toBe('');
    expect(host!.textContent).toContain('#срочно-проверка');
  });

  it('блокирует поле тега во время запроса и игнорирует повторный Enter (#693)', async () => {
    mountSheet();
    await flush();

    let resolvePatch!: (v: unknown) => void;
    updateRecordMock.mockImplementationOnce(() => new Promise((resolve) => { resolvePatch = resolve; }));

    const tagInput = host!.querySelector<HTMLInputElement>('input[placeholder="+ тег"]')!;
    tagInput.value = 'релиз';
    tagInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    tagInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    await nextTick();

    expect(tagInput.disabled).toBe(true);
    tagInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    await flush();
    expect(updateRecordMock).toHaveBeenCalledTimes(1);

    resolvePatch(makeTask({ data: { tags: ['старый', 'релиз'] } }));
    recordMock.mockResolvedValueOnce(makeTask({ data: { tags: ['старый', 'релиз'] } }));
    await flush();
    expect(tagInput.disabled).toBe(false);
    expect(tagInput.value).toBe('');
  });
});
