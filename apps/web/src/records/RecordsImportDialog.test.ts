// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  importRecords: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock('../api', () => ({ api: { importRecords: mocks.importRecords } }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: mocks.toastError, warning: mocks.toastWarning, success: mocks.toastSuccess },
}));
vi.mock('@/components/ui/dialog', () => {
  const block = { template: '<div><slot /></div>' };
  return { Dialog: block, DialogContent: block, DialogDescription: block, DialogFooter: block, DialogHeader: block, DialogTitle: block };
});

import RecordsImportDialog from './RecordsImportDialog.vue';

let app: App | undefined;
let host: HTMLDivElement;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
};

function mount(objectTypeKey = 'deal', typeName = 'Сделка'): void {
  const open = ref(true);
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    setup: () => () => h(RecordsImportDialog, {
      objectTypeKey,
      typeName,
      open: open.value,
      'onUpdate:open': (v: boolean) => { open.value = v; },
    }),
  });
  app.mount(host);
}

function button(label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; });

describe('RecordsImportDialog (W9-10)', () => {
  it('отклоняет .xlsx и ZIP-байты PK\\x03\\x04 с понятным сообщением и не заполняет CSV', async () => {
    mount();
    await flush();
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;

    const xlsx = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])], 'deals.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    Object.defineProperty(input, 'files', { configurable: true, value: [xlsx] });
    input.dispatchEvent(new Event('change'));
    await flush();

    expect(host.querySelector('[data-test="import-file-error"]')?.textContent).toContain('Для импорта сохраните Excel как CSV (UTF-8)');
    expect(mocks.toastError).toHaveBeenCalledWith(
      'Неподдерживаемый формат файла',
      { description: 'Для импорта сохраните Excel как CSV (UTF-8)' },
    );
    expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('');

    // Маскированный под .csv бинарный ZIP/XLSX с сигнатурой PK\x03\x04
    mocks.toastError.mockClear();
    const fakeCsv = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])], 'renamed.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { configurable: true, value: [fakeCsv] });
    input.dispatchEvent(new Event('change'));
    await flush();

    expect(mocks.toastError).toHaveBeenCalledWith(
      'Неподдерживаемый формат файла',
      { description: 'Для импорта сохраните Excel как CSV (UTF-8)' },
    );
    expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('');
  });

  it('не показывает зелёный toast.success и блокирует «Импортировать», когда годных строк 0', async () => {
    mocks.importRecords.mockResolvedValue({
      total: 3,
      created: 0,
      failed: 3,
      columns: { title: false, status: false, fields: [], ignored: ['bad'] },
      results: [{ row: 2, ok: false, error: 'Нет названия' }],
    });
    mount();
    await flush();

    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = 'bad\n1\n2\n3';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    button('Проверить')!.click();
    await flush();

    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith('Нет корректных строк для импорта', expect.any(Object));
    expect(button('Импортировать')!.disabled).toBe(true);
  });

  it('после ошибки загрузки нового файла очищает старый CSV и предпросмотр и блокирует импорт (#539)', async () => {
    mocks.importRecords.mockResolvedValue({
      total: 1,
      created: 1,
      failed: 0,
      columns: { title: true, status: false, fields: [], ignored: [] },
      results: [{ row: 2, ok: true }],
      dryRun: true,
    });
    mount();
    await flush();

    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const validCsv = new File(['Название\nСделка 1'], 'deals.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { configurable: true, value: [validCsv] });
    input.dispatchEvent(new Event('change'));
    await flush();

    expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Название\nСделка 1');
    button('Проверить')!.click();
    await flush();

    expect(host.textContent).toContain('Предпросмотр');
    expect(button('Импортировать')!.disabled).toBe(false);

    // Пытаемся заменить файл на .xlsx — старый CSV и предпросмотр должны исчезнуть,
    // сообщение об ошибке должно остаться видимым, а кнопки — заблокироваться.
    mocks.importRecords.mockClear();
    const badXlsx = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'bad.xlsx');
    Object.defineProperty(input, 'files', { configurable: true, value: [badXlsx] });
    input.dispatchEvent(new Event('change'));
    await flush();

    expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('');
    expect(host.querySelector('[data-test="import-file-error"]')?.textContent).toContain('Для импорта сохраните Excel как CSV (UTF-8)');
    expect(host.textContent).not.toContain('Предпросмотр');
    expect(button('Проверить')!.disabled).toBe(true);
    expect(button('Импортировать')!.disabled).toBe(true);

    button('Импортировать')!.click();
    await flush();
    expect(mocks.importRecords).not.toHaveBeenCalled();

    // Повторная загрузка корректного CSV снова разблокирует проверку и убирает ошибку
    const nextCsv = new File(['Название\nСделка 2'], 'deals2.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { configurable: true, value: [nextCsv] });
    input.dispatchEvent(new Event('change'));
    await flush();

    expect(host.querySelector('[data-test="import-file-error"]')).toBeNull();
    expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Название\nСделка 2');
    expect(button('Проверить')!.disabled).toBe(false);
  });

  it('очищает предыдущий CSV и при бинарном .csv или ошибке чтения файла (#539)', async () => {
    mount();
    await flush();
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = 'Название\nСтарая строка';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    const brokenFile = new File(['x'], 'broken.csv', { type: 'text/csv' });
    vi.spyOn(brokenFile, 'text').mockRejectedValue(new Error('Permission denied'));
    Object.defineProperty(input, 'files', { configurable: true, value: [brokenFile] });
    input.dispatchEvent(new Event('change'));
    await flush();

    expect(textarea.value).toBe('');
    expect(host.querySelector('[data-test="import-file-error"]')?.textContent).toContain('Permission denied');
    expect(button('Проверить')!.disabled).toBe(true);
    expect(button('Импортировать')!.disabled).toBe(true);
  });

  it('показывает подсказку про обязательные колонки для задач и встреч (#537)', async () => {
    mount('task', 'Задача');
    await flush();
    expect(host.textContent).toContain('Исполнители');
    expect(host.textContent).toContain('Срок');

    app?.unmount();
    host.remove();
    mount('meeting', 'Встреча');
    await flush();
    expect(host.textContent).toContain('Начало');
  });
});
