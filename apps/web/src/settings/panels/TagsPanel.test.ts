// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import TagsPanel from './TagsPanel.vue';

const { tagsMock, createTagMock, deleteTagMock, confirmActionMock, toastSuccess, toastError, loadTagsMock } = vi.hoisted(() => ({
  tagsMock: vi.fn(),
  createTagMock: vi.fn(),
  deleteTagMock: vi.fn(),
  confirmActionMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  loadTagsMock: vi.fn(),
}));

vi.mock('../../api', () => ({
  api: {
    tags: tagsMock,
    createTag: createTagMock,
    updateTag: vi.fn(),
    deleteTag: deleteTagMock,
  },
}));
vi.mock('../../tags', () => ({ loadTags: loadTagsMock }));
vi.mock('@/auth', async () => ({
  currentUser: (await import('vue')).ref({ id: 1, role: 'admin' }),
}));
vi.mock('@/lib/action-help', () => ({ confirmAction: confirmActionMock }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: toastSuccess, error: toastError } }));
vi.mock('@/components/ui/dialog', async () => {
  const { defineComponent, h } = await import('vue');
  const Dialog = defineComponent({
    props: { open: Boolean },
    emits: ['update:open'],
    setup(props, { slots }) {
      return () => (props.open ? h('div', { 'data-test': 'tag-delete-dialog' }, slots.default?.()) : null);
    },
  });
  const slot = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) });
  return { Dialog, DialogContent: slot, DialogHeader: slot, DialogTitle: slot, DialogDescription: slot, DialogFooter: slot };
});

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };

async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(TagsPanel);
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  tagsMock.mockResolvedValue([
    { id: 1, name: 'Пустой', color: '#3d85c6', usage: 0 },
    { id: 2, name: 'В работе', color: '#3d85c6', usage: 5 },
  ]);
  deleteTagMock.mockResolvedValue({ removedFrom: 0 });
  loadTagsMock.mockResolvedValue(undefined);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
});

describe('TagsPanel — безопасное удаление тегов', () => {
  it('требует confirmAction с destructive=true для тега с 0 записей и не удаляет при отмене', async () => {
    await mount();
    const deleteBtn = host!.querySelector<HTMLButtonElement>('button[aria-label="Удалить тег Пустой"]')!;

    confirmActionMock.mockResolvedValueOnce(false);
    deleteBtn.click();
    await flush();
    expect(confirmActionMock).toHaveBeenCalledWith(
      'Удалить тег «Пустой»?',
      expect.objectContaining({ effect: expect.any(String), scope: expect.any(String), undo: expect.any(String) }),
      expect.objectContaining({ destructive: true, confirmLabel: 'Удалить' }),
    );
    expect(deleteTagMock).not.toHaveBeenCalled();

    confirmActionMock.mockResolvedValueOnce(true);
    deleteBtn.click();
    await flush();
    expect(deleteTagMock).toHaveBeenCalledWith(1, false);
  });

  it('отмена диалога для тега с записями НЕ вызывает deleteTag', async () => {
    await mount();
    const deleteBtn = host!.querySelector<HTMLButtonElement>('button[aria-label="Удалить тег В работе"]')!;
    deleteBtn.click();
    await flush();

    const dialog = host!.querySelector('[data-test="tag-delete-dialog"]')!;
    expect(dialog).not.toBeNull();
    const cancelBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.trim() === 'Отмена')!;
    cancelBtn.click();
    await flush();

    expect(host!.querySelector('[data-test="tag-delete-dialog"]')).toBeNull();
    expect(deleteTagMock).not.toHaveBeenCalled();
  });

  it('подтверждение диалога удаляет тег из справочника или снимает и с записей по выбору чекбокса', async () => {
    await mount();
    host!.querySelector<HTMLButtonElement>('button[aria-label="Удалить тег В работе"]')!.click();
    await flush();

    const dialog = host!.querySelector('[data-test="tag-delete-dialog"]')!;
    dialog.querySelector<HTMLButtonElement>('[aria-label="Снять тег со всех записей"]')!.click();
    await flush();

    const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Снять и удалить'))!;
    confirmBtn.click();
    await flush();

    expect(deleteTagMock).toHaveBeenCalledWith(2, true);
  });
});

describe('#609 TagsPanel — защита от дублей при добавлении тега', () => {
  it('блокирует повторное добавление существующего тега (в т.ч. с лишними пробелами) без перезаписи', async () => {
    await mount();
    const input = host!.querySelector<HTMLInputElement>('input[aria-label="Название нового тега"]')!;
    const submitBtn = host!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const form = host!.querySelector<HTMLFormElement>('form')!;

    input.value = '  В   работе  ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    expect(submitBtn.disabled).toBe(true);
    expect(host!.querySelector('[data-test="tag-duplicate-error"]')?.textContent).toContain('Тег «В работе» уже существует');

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(createTagMock).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith('Тег «В работе» уже существует');
  });

  it('показывает ошибку и не сбрасывает ввод при серверном 409', async () => {
    createTagMock.mockRejectedValueOnce(new Error('Тег «Новый» уже существует'));
    await mount();
    const input = host!.querySelector<HTMLInputElement>('input[aria-label="Название нового тега"]')!;
    const form = host!.querySelector<HTMLFormElement>('form')!;

    input.value = 'Новый';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(createTagMock).toHaveBeenCalledWith({ name: 'Новый', color: '#3d85c6' });
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith('Тег «Новый» уже существует');
    expect(input.value).toBe('Новый');
  });
});
