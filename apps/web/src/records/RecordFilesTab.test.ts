// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import RecordFilesTab from './RecordFilesTab.vue';

const api = vi.hoisted(() => ({
  recordAttachments: vi.fn(), uploadAttachmentVersion: vi.fn(), uploadRecordAttachment: vi.fn(), deleteRecordAttachment: vi.fn(),
}));
vi.mock('../api', () => ({ api }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 7, role: 'member' } } }));
vi.mock('@/documents/templates/templates-api', () => ({ templatesApi: {} }));
vi.mock('@/components/ui/dialog', () => {
  const block = { template: '<div><slot /></div>' };
  return {
    Dialog: { props: ['open'], template: '<div v-if="open"><slot /></div>' },
    DialogContent: block, DialogHeader: block, DialogTitle: block,
  };
});
vi.mock('@/components/ui/button', () => ({ Button: { template: '<button><slot /></button>' } }));
vi.mock('@/components/ui/tooltip', () => {
  const block = { template: '<div><slot /></div>' };
  return { Tooltip: block, TooltipProvider: block, TooltipTrigger: block, TooltipContent: block };
});
vi.mock('./AttachmentThumbnail.vue', () => ({ default: { render: () => null } }));

const original = { id: 4, version: 2, canRevise: true, filename: 'Смета.xlsx', source: 'upload',
  size: 15, mimeType: null, createdAt: '2026-01-01T10:00:00Z', uploadedBy: 7, hasContent: true };
let app: App;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 6; i++) await nextTick(); };
const button = (label: string) => [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === label);
async function selectFile(filename: string, version = false) {
  const input = host.querySelector<HTMLInputElement>(version ? 'input[type=file]:not([multiple])' : 'input[type=file][multiple]')!;
  const file = new File(['новая'], filename);
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  input.dispatchEvent(new Event('change'));
  await flush();
  return file;
}
beforeEach(async () => {
  vi.resetAllMocks();
  api.recordAttachments.mockResolvedValue([original]);
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(RecordFilesTab, { recordId: 10 });
  app.mount(host);
  await flush();
});
afterEach(() => { app.unmount(); host.remove(); });

describe('обновление файла в записи', () => {
  it('при совпадении имени добавляет версию, не удаляя оригинал', async () => {
    const file = await selectFile(original.filename);
    expect(api.uploadAttachmentVersion).not.toHaveBeenCalled();
    button('Добавить версию')!.click();
    await flush();
    expect(api.uploadAttachmentVersion).toHaveBeenCalledWith(10, 4, 2, file, expect.anything());
    expect(api.deleteRecordAttachment).not.toHaveBeenCalled();
    expect(api.recordAttachments).toHaveBeenLastCalledWith(10, true);
  });
  it('отменяет совпадение имён без изменения записи и позволяет выбрать другую версию', async () => {
    await selectFile(original.filename);
    button('Не загружать')!.click();
    await flush();
    expect(api.uploadAttachmentVersion).not.toHaveBeenCalled();
    expect(api.uploadRecordAttachment).not.toHaveBeenCalled();
    button('Новая версия')!.click();
    const file = await selectFile('Другой файл.xlsx', true);
    expect(api.uploadAttachmentVersion).toHaveBeenCalledWith(10, 4, 2, file, expect.anything());
  });
  it('прерывает загрузку по кнопке «Отмена»', async () => {
    api.uploadAttachmentVersion.mockImplementation((_r, _a, _v, _file, signal: AbortSignal) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Отмена')))));
    button('Новая версия')!.click();
    await selectFile('Другой файл.xlsx', true);
    button('Отмена')!.click();
    await flush();
    expect(api.uploadAttachmentVersion.mock.calls[0]![4].aborted).toBe(true);
    expect(api.deleteRecordAttachment).not.toHaveBeenCalled();
    expect(host.textContent).toContain(original.filename);
  });
});
