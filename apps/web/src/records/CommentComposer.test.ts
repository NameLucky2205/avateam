// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import CommentComposer from './CommentComposer.vue';
const mocks = vi.hoisted(() => ({ upload: vi.fn(), remove: vi.fn(), send: vi.fn() }));
vi.mock('../api', () => ({ api: { uploadRecordAttachment: mocks.upload, deleteRecordAttachment: mocks.remove } }));
vi.mock('./ImageMarkupDialog.vue', () => ({ __esModule: true, default: defineComponent({
  emits: ['finish'],
  setup: (_, { emit }) => () => h('button', { 'data-clean': '', onClick: () =>
    emit('finish', new File(['clean'], 'снимок.png', { type: 'image/png' })) }, 'Подтвердить'),
}) }));
vi.mock('./RichCommentEditor.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { __esModule: true, default: defineComponent({ setup(_props, { expose }) {
    expose({ read: () => ({ text: '', html: '' }), clear: vi.fn(), setHtml: vi.fn(), focus: vi.fn() });
    return () => h('textarea', { 'aria-label': 'Комментарий' });
  } }) };
});
let app: App | undefined;
let host: HTMLDivElement;
const recordId = ref(20);
const composer = ref<InstanceType<typeof CommentComposer> | null>(null);
const flush = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };
async function mount(): Promise<void> {
  host = document.createElement('div'); document.body.append(host);
  app = createApp(defineComponent({ setup: () => () => h(CommentComposer, { ref: composer, users: [], recordId: recordId.value, onSend: mocks.send }) }));
  app.mount(host); await flush(); await flush();
}
function paste(file: File): void {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files: [file] } });
  host.querySelector('textarea')!.dispatchEvent(event);
}
beforeEach(() => { vi.clearAllMocks(); mocks.remove.mockResolvedValue({ ok: true }); recordId.value = 20; });
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; });

describe('файлы в комментарии', () => {
  it('вставка создаёт скрытый черновик, отправляет ссылку и сохраняет её до подтверждения сервера', async () => {
    mocks.upload.mockResolvedValue({ id: 44, filename: 'снимок.png' });
    await mount(); const file = new File(['image'], 'снимок.png', { type: 'image/png' }); paste(file); await flush();
    expect(mocks.upload).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(host.querySelector('[data-clean]')).not.toBeNull());
    host.querySelector<HTMLButtonElement>('[data-clean]')!.click();
    await flush();
    expect(mocks.upload).toHaveBeenCalledWith(20, expect.any(File), { draft: true });
    expect(mocks.upload.mock.calls[0]![1]).not.toBe(file);
    expect(await mocks.upload.mock.calls[0]![1].text()).toBe('clean');
    const send = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Отправить'))!;
    send.click(); await flush();
    expect(mocks.send).toHaveBeenCalledWith({ text: 'Файлы', html: '', isHidden: false, attachmentIds: [44] });
    expect(composer.value?.hasDraft()).toBe(true);
    expect(host.textContent).toContain('снимок.png');
    composer.value?.sent(); await flush();
    expect(composer.value?.hasDraft()).toBe(false);
  });

  it('опоздавшая загрузка другой записи не попадает в новый комментарий', async () => {
    let resolve!: (value: { id: number; filename: string }) => void;
    mocks.upload.mockReturnValue(new Promise((done) => { resolve = done; }));
    await mount(); paste(new File(['x'], 'старый.txt')); await flush();
    recordId.value = 21; await flush();
    resolve({ id: 44, filename: 'старый.png' }); await flush();
    expect(composer.value?.hasDraft()).toBe(false);
    expect(host.textContent).not.toContain('старый.png');
  });

  it('для обращения включает внутренний режим по умолчанию и сохраняет его после отправки', async () => {
    mocks.upload.mockResolvedValue({ id: 55, filename: 'note.png' });
    host = document.createElement('div'); document.body.append(host);
    app = createApp(defineComponent({
      setup: () => () => h(CommentComposer, { ref: composer, users: [], recordId: 30, defaultInternal: true, onSend: mocks.send }),
    }));
    app.mount(host); await flush(); await flush();
    expect(host.querySelector('[data-test="comment-internal-banner"]')?.textContent).toContain('Только для команды (клиент не увидит)');
    paste(new File(['x'], 'note.txt')); await flush();
    const saveBtn = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Сохранить заметку'))!;
    saveBtn.click(); await flush();
    expect(mocks.send).toHaveBeenCalledWith({ text: 'Файлы', html: '', isHidden: true, attachmentIds: [55] });
    composer.value?.sent(); await flush();
    // После отправки внутренний режим НЕ сбрасывается обратно в публичный!
    expect(host.querySelector('[data-test="comment-internal-banner"]')).not.toBeNull();
  });

  it('если пользователь явно включил внутренний режим на обычной записи, после отправки флаг не сбрасывается (DANGEROUS_DEFAULT #3)', async () => {
    mocks.upload.mockResolvedValue({ id: 77, filename: 'doc.pdf' });
    await mount();
    expect(host.querySelector('[data-test="comment-internal-banner"]')).toBeNull();
    const checkbox = host.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    checkbox.click(); await flush();
    expect(host.querySelector('[data-test="comment-internal-banner"]')).not.toBeNull();
    paste(new File(['x'], 'doc.pdf', { type: 'application/pdf' })); await flush();
    expect(composer.value?.hasDraftFiles()).toBe(true);
    const saveBtn = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Сохранить заметку'))!;
    saveBtn.click(); await flush();
    expect(mocks.send).toHaveBeenCalledWith({ text: 'Файлы', html: '', isHidden: true, attachmentIds: [77] });
    composer.value?.sent(); await flush();
    expect(composer.value?.hasDraftFiles()).toBe(false);
    expect(host.querySelector('[data-test="comment-internal-banner"]')).not.toBeNull();
  });

  it('удаление чипа чернового вложения по «×» отправляет DELETE на сервер (W7-BUG-02)', async () => {
    mocks.upload.mockResolvedValue({ id: 88, version: 1, filename: 'draft.txt' });
    await mount();
    paste(new File(['x'], 'draft.txt', { type: 'text/plain' })); await flush();
    expect(composer.value?.hasDraftFiles()).toBe(true);

    const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Убрать draft.txt из комментария"]')!;
    removeBtn.click(); await flush();
    expect(composer.value?.hasDraftFiles()).toBe(false);
    expect(mocks.remove).toHaveBeenCalledWith(20, 88, 1);
  });

  it('смена recordId и опоздавшая загрузка удаляют осиротевшие черновые вложения на сервере (W7-BUG-03)', async () => {
    mocks.upload.mockResolvedValue({ id: 91, version: 1, filename: 'orphan.txt' });
    await mount();
    paste(new File(['x'], 'orphan.txt', { type: 'text/plain' })); await flush();
    expect(composer.value?.hasDraftFiles()).toBe(true);

    recordId.value = 21; await flush();
    expect(composer.value?.hasDraftFiles()).toBe(false);
    expect(mocks.remove).toHaveBeenCalledWith(20, 91, 1);
  });
});
