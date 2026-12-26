// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import {
  cancelActiveDialog,
  confirmDialogState,
  openConfirmDialog,
  openPromptDialog,
  resetConfirmDialogs,
  resolveConfirmDialog,
  resolvePromptDialog,
} from './confirm-dialog';
import { confirmAction } from './action-help';
import GlobalConfirmDialog from '@/components/GlobalConfirmDialog.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

function mountDialog(): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(GlobalConfirmDialog) });
  app.mount(host);
}

afterEach(() => {
  resetConfirmDialogs();
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
  vi.restoreAllMocks();
});

describe('confirm-dialog state service', () => {
  it('openConfirmDialog resolves true on confirm and false on cancel', async () => {
    const p1 = openConfirmDialog({
      title: 'Удалить запись?',
      message: 'Запись попадёт в Корзину.',
      confirmLabel: 'Удалить',
      destructive: true,
    });
    expect(confirmDialogState.current?.kind).toBe('confirm');
    expect(confirmDialogState.current?.title).toBe('Удалить запись?');
    if (confirmDialogState.current?.kind === 'confirm') {
      expect(confirmDialogState.current.destructive).toBe(true);
      expect(confirmDialogState.current.confirmLabel).toBe('Удалить');
    }
    resolveConfirmDialog(true);
    await expect(p1).resolves.toBe(true);
    expect(confirmDialogState.current).toBeNull();

    const p2 = openConfirmDialog({ title: 'Продолжить?' });
    cancelActiveDialog();
    await expect(p2).resolves.toBe(false);
    expect(confirmDialogState.current).toBeNull();
  });

  it('openPromptDialog supports submit, cancel, defaultValue, and required validation', async () => {
    const p1 = openPromptDialog({
      title: 'Комментарий к переходу',
      message: 'Комментарий обязателен.',
      defaultValue: '',
      multiline: true,
      required: true,
      confirmLabel: 'Перевести',
    });
    expect(confirmDialogState.current?.kind).toBe('prompt');
    // Пустое значение при required: true не закрывает диалог.
    resolvePromptDialog('   ');
    expect(confirmDialogState.current).not.toBeNull();

    resolvePromptDialog('Готово к проверке');
    await expect(p1).resolves.toBe('Готово к проверке');
    expect(confirmDialogState.current).toBeNull();

    const p2 = openPromptDialog({ title: 'Переименовать', defaultValue: 'Старое' });
    cancelActiveDialog();
    await expect(p2).resolves.toBeNull();
  });

  it('queues concurrent dialogs in FIFO order', async () => {
    const first = openConfirmDialog({ title: 'Первый вопрос' });
    const second = openPromptDialog({ title: 'Второй вопрос', defaultValue: 'abc' });
    expect(confirmDialogState.current?.title).toBe('Первый вопрос');
    expect(confirmDialogState.queue).toHaveLength(1);

    resolveConfirmDialog(true);
    await expect(first).resolves.toBe(true);
    expect(confirmDialogState.current?.title).toBe('Второй вопрос');
    expect(confirmDialogState.queue).toHaveLength(0);

    resolvePromptDialog('xyz');
    await expect(second).resolves.toBe('xyz');
    expect(confirmDialogState.current).toBeNull();
  });

  it('confirmAction resolves asynchronously via DS dialog without calling window.confirm', async () => {
    const nativeConfirm = vi.spyOn(window, 'confirm');

    const pending = confirmAction('Удалить тег «Тест»?', {
      effect: 'Тег исчезнет.',
      scope: 'Только выбранный тег.',
      undo: 'Создайте тег заново.',
    });

    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(confirmDialogState.current?.kind).toBe('confirm');
    expect(confirmDialogState.current?.title).toBe('Удалить тег «Тест»?');
    expect(confirmDialogState.current?.message).toContain('Что произойдёт: Тег исчезнет.');
    expect(confirmDialogState.current?.message).toContain('Затронет: Только выбранный тег.');
    expect(confirmDialogState.current?.message).toContain('Как отменить: Создайте тег заново.');
    if (confirmDialogState.current?.kind === 'confirm') {
      expect(confirmDialogState.current.destructive).toBe(true);
    }

    resolveConfirmDialog(true);
    await expect(pending).resolves.toBe(true);
    expect(nativeConfirm).not.toHaveBeenCalled();
  });
});

describe('GlobalConfirmDialog component', () => {
  it('renders confirm dialog and resolves via button click', async () => {
    mountDialog();
    const pending = openConfirmDialog({
      title: 'Подтвердить действие?',
      message: 'Изменение вступит в силу сразу.',
      confirmLabel: 'Да, сделать',
      cancelLabel: 'Нет',
    });
    await flush();

    const dialog = document.body.querySelector<HTMLElement>('[data-test="global-confirm-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Подтвердить действие?');
    expect(dialog?.textContent).toContain('Изменение вступит в силу сразу.');

    const confirmBtn = dialog!.querySelector<HTMLButtonElement>('[data-test="global-dialog-confirm"]');
    expect(confirmBtn?.textContent?.trim()).toBe('Да, сделать');
    confirmBtn!.click();
    await flush();

    await expect(pending).resolves.toBe(true);
    expect(document.body.querySelector('[data-test="global-confirm-dialog"]')).toBeNull();
  });

  it('enforces required prompt input and submits value via form', async () => {
    mountDialog();
    const pending = openPromptDialog({
      title: 'Комментарий к переходу',
      multiline: true,
      required: true,
      confirmLabel: 'Перевести',
    });
    await flush();

    const dialog = document.body.querySelector<HTMLElement>('[data-test="global-confirm-dialog"]')!;
    const textarea = dialog.querySelector<HTMLTextAreaElement>('[data-test="global-dialog-input"]')!;
    const submitBtn = dialog.querySelector<HTMLButtonElement>('[data-test="global-dialog-confirm"]')!;
    expect(textarea.tagName).toBe('TEXTAREA');
    expect(submitBtn.disabled).toBe(true);

    textarea.value = 'Согласовано с клиентом';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    expect(submitBtn.disabled).toBe(false);
    dialog.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    await expect(pending).resolves.toBe('Согласовано с клиентом');
  });

  it('cancels prompt dialog via cancel button', async () => {
    mountDialog();
    const pending = openPromptDialog({
      title: 'Новое имя',
      defaultValue: 'Отчёт 1',
    });
    await flush();

    const dialog = document.body.querySelector<HTMLElement>('[data-test="global-confirm-dialog"]')!;
    const input = dialog.querySelector<HTMLInputElement>('[data-test="global-dialog-input"]')!;
    expect(input.value).toBe('Отчёт 1');

    dialog.querySelector<HTMLButtonElement>('[data-test="global-dialog-cancel"]')!.click();
    await flush();

    await expect(pending).resolves.toBeNull();
  });
});
