// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, ref, type App } from 'vue';
import RecordPageEditor from './RecordPageEditor.vue';
import type { PageSource } from './page-source';

vi.mock('../api', () => ({ api: {} }));

const mounts: { app: App; element: HTMLDivElement }[] = [];

function render(props: { showFilePicker?: boolean; readonly?: boolean } = {}) {
  const source: PageSource = {
    key: 'test',
    load: async () => ({ content: '<p>Текст статьи</p>', updatedAt: null }),
    save: vi.fn(async () => ({ updatedAt: null })),
    saveOnLeave: () => true,
    uploadImage: vi.fn(),
    uploadFile: vi.fn(async (file) => ({ filename: file.name, url: `/api/wiki-files/${encodeURIComponent(file.name)}` })),
  };
  const element = document.createElement('div');
  document.body.append(element);
  const app = createApp({ render: () => h(RecordPageEditor, { source, ...props }) });
  app.mount(element);
  mounts.push({ app, element });
  return { element, source };
}

afterEach(() => {
  vi.useRealTimers();
  for (const { app, element } of mounts.splice(0)) {
    app.unmount();
    element.remove();
  }
});

describe('выбор вложений в редакторе статьи', () => {
  it('открывает выбор файлов и сохраняет PDF отдельными ссылками с исходными именами', async () => {
    const { element, source } = render({ showFilePicker: true });
    await vi.waitFor(() => expect(element.querySelector('input[type=file]')).toBeTruthy());
    const input = element.querySelector<HTMLInputElement>('input[type=file]')!;
    const picker = [...element.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Прикрепить файл');
    const click = vi.spyOn(input, 'click');
    picker?.click();
    expect(click).toHaveBeenCalledOnce();
    expect(input.multiple).toBe(true);

    const files = ['Инструкция ЛИС.pdf', 'Схема работ.pdf'].map((name) => new File(['test'], name, { type: 'application/pdf' }));
    let completeFirstSave!: (value: { updatedAt: null }) => void;
    const firstSave = new Promise<{ updatedAt: null }>((resolve) => { completeFirstSave = resolve; });
    let completeSecondUpload!: (value: { filename: string; url: string }) => void;
    const secondUpload = new Promise<{ filename: string; url: string }>((resolve) => { completeSecondUpload = resolve; });
    vi.mocked(source.save).mockImplementationOnce(() => firstSave);
    vi.mocked(source.uploadFile!).mockResolvedValueOnce({ filename: files[0]!.name, url: '/api/wiki-files/first' })
      .mockImplementationOnce(() => secondUpload);

    vi.useFakeTimers();
    Object.defineProperty(input, 'files', { value: files });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(1200);
    expect(source.save).toHaveBeenCalledOnce();

    completeSecondUpload({ filename: files[1]!.name, url: '/api/wiki-files/second' });
    await vi.advanceTimersByTimeAsync(1200);
    const links = [...element.querySelectorAll('.tiptap a')];
    expect(links.map((link) => link.textContent)).toEqual(files.map((file) => file.name));
    expect(links[0]?.parentElement).not.toBe(links[1]?.parentElement);
    expect(source.uploadFile).toHaveBeenCalledTimes(2);
    expect(source.uploadImage).not.toHaveBeenCalled();
    expect(source.save).toHaveBeenCalledOnce();

    completeFirstSave({ updatedAt: null });
    await vi.advanceTimersByTimeAsync(1200);
    expect(source.save).toHaveBeenCalledTimes(2);
    for (const file of files) {
      expect(source.save).toHaveBeenLastCalledWith(expect.stringContaining(file.name));
    }
  });

  it('скрывает выбор файлов без явного включения и в режиме чтения', async () => {
    const otherEditor = render();
    const readOnly = render({ showFilePicker: true, readonly: true });
    for (const { element } of [otherEditor, readOnly]) {
      await vi.waitFor(() => expect(element.querySelector('.tiptap')).toBeTruthy());
      expect(element.querySelector('input[type=file]')).toBeNull();
    }
  });
});

describe('картинки в описании (жучок №244)', () => {
  it('вторая картинка не выбивает первую: после сохранения адрес первой остаётся известным', async () => {
    const { element, source } = render({ showFilePicker: true });
    await vi.waitFor(() => expect(element.querySelector('input[type=file]')).toBeTruthy());
    const input = element.querySelector<HTMLInputElement>('input[type=file]')!;
    const keys = ['a'.repeat(64), 'b'.repeat(64)];
    vi.mocked(source.uploadImage).mockResolvedValueOnce({ key: keys[0]!, filename: 'one.png' })
      .mockResolvedValueOnce({ key: keys[1]!, filename: 'two.png' });
    const revoke = vi.spyOn(URL, 'revokeObjectURL');

    vi.useFakeTimers();
    const pick = async (name: string) => {
      Object.defineProperty(input, 'files', { value: [new File(['png'], name, { type: 'image/png' })], configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(1300);
    };
    await pick('one.png');
    expect(source.save).toHaveBeenCalledTimes(1);
    expect(source.save).toHaveBeenLastCalledWith(expect.stringContaining(`/api/files/${keys[0]}`));
    // Картинка осталась в документе — её адрес отзывать нельзя.
    expect(revoke).not.toHaveBeenCalled();

    await pick('two.png');
    expect(source.save).toHaveBeenCalledTimes(2);
    const saved = vi.mocked(source.save).mock.calls[1]![0];
    expect(saved).toContain(`/api/files/${keys[0]}`);
    expect(saved).toContain(`/api/files/${keys[1]}`);
    expect(saved).not.toContain('blob:');
  });
});

describe('содержание страницы (жучок №246)', () => {
  function renderWith(content: string) {
    const source: PageSource = {
      key: 'toc', load: async () => ({ content, updatedAt: null }),
      save: vi.fn(async () => ({ updatedAt: null })), saveOnLeave: () => true, uploadImage: vi.fn(),
    };
    const element = document.createElement('div');
    document.body.append(element);
    const app = createApp({ render: () => h(RecordPageEditor, { source }) });
    app.mount(element);
    mounts.push({ app, element });
    return element;
  }

  it('без заголовков содержания нет', async () => {
    const element = renderWith('<p>Просто текст</p>');
    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Просто текст'));
    expect(element.querySelector('[data-test="page-outline"]')).toBeNull();
  });

  it('по заголовкам строится содержание с отступами, щелчок прокручивает к разделу', async () => {
    const element = renderWith('<h1>Установка</h1><p>шаги</p><h2>Windows</h2><p>…</p><h1>Настройка</h1>');
    await vi.waitFor(() => expect(element.querySelector('[data-test="page-outline"]')).toBeTruthy());
    const items = [...element.querySelectorAll<HTMLButtonElement>('[data-test="page-outline"] li button')];
    expect(items.map((b) => b.textContent)).toEqual(['Установка', 'Windows', 'Настройка']);
    expect(items[1]!.parentElement!.style.paddingLeft).toBe('14px');
    const heading = [...element.querySelectorAll<HTMLElement>('.tiptap h2')][0]!;
    const scroll = vi.fn();
    heading.scrollIntoView = scroll;
    items[1]!.click();
    expect(scroll).toHaveBeenCalledOnce();
  });
});

describe('явное сохранение и режим чтения для вики (GitLab #323)', () => {
  type EditorApi = { saveNow: () => Promise<boolean>; discard: () => Promise<void>; dirty: boolean };

  function renderManual(initialReadonly: boolean) {
    const readonly = ref(initialReadonly);
    const editorRef = ref<EditorApi | null>(null);
    const source: PageSource = {
      key: 'wiki:42',
      load: async () => ({ content: '<p>Исходный текст</p>', updatedAt: '2026-12-10T10:00:00Z' }),
      save: vi.fn(async () => ({ updatedAt: '2026-12-10T10:05:00Z' })),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };
    const element = document.createElement('div');
    document.body.append(element);
    const app = createApp({
      render: () => h(RecordPageEditor, {
        ref: editorRef,
        source,
        readonly: readonly.value,
        manualSave: true,
      }),
    });
    app.mount(element);
    mounts.push({ app, element });
    return { element, source, readonly, editorRef, app };
  }

  it('открытие в режиме чтения и размонтирование делают 0 запросов на запись', async () => {
    const { element, source, app } = renderManual(true);
    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Исходный текст'));
    expect(element.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('false');

    app.unmount();
    element.remove();
    mounts.pop();

    expect(source.save).not.toHaveBeenCalled();
    expect(source.saveOnLeave).not.toHaveBeenCalled();
  });

  it('в режиме manualSave автосохранение отключено; discard откатывает без записи, saveNow сохраняет один раз', async () => {
    const { element, source, editorRef } = renderManual(false);
    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Исходный текст'));

    vi.useFakeTimers();
    // Эмулируем правку через кнопку «Жирный» (выделение/команда) или вставку эмодзи из панели.
    // Замена через «Поиск и замена» напрямую вызывает изменение документа и scheduleSave.
    const searchBtn = [...element.querySelectorAll('button')].find((b) => b.title === 'Поиск и замена')!;
    searchBtn.click();
    await vi.waitFor(() => expect(element.querySelector('input[placeholder="Найти"]')).toBeTruthy());
    const findInput = element.querySelector<HTMLInputElement>('input[placeholder="Найти"]')!;
    const replaceInput = element.querySelector<HTMLInputElement>('input[placeholder="Заменить на"]')!;
    findInput.value = 'Исходный';
    findInput.dispatchEvent(new Event('input', { bubbles: true }));
    replaceInput.value = 'Изменённый';
    replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
    const replaceBtn = [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Заменить всё')!;
    replaceBtn.click();

    await vi.advanceTimersByTimeAsync(5000);
    // Никакого автосохранения даже спустя 5 секунд.
    expect(source.save).not.toHaveBeenCalled();
    expect(element.querySelector('.tiptap')?.textContent).toContain('Изменённый');

    // Отмена откатывает текст без запросов на запись.
    await editorRef.value!.discard();
    expect(source.save).not.toHaveBeenCalled();
    expect(element.querySelector('.tiptap')?.textContent).toContain('Исходный текст');

    // Повторная правка + явное сохранение.
    replaceBtn.click();
    const dirtyBeforeUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyBeforeUnload);
    expect(dirtyBeforeUnload.defaultPrevented).toBe(true);
    expect(source.saveOnLeave).not.toHaveBeenCalled();

    const ok = await editorRef.value!.saveNow();
    expect(ok).toBe(true);
    expect(source.save).toHaveBeenCalledOnce();
    expect(source.save).toHaveBeenCalledWith(expect.stringContaining('Изменённый'));

    const cleanBeforeUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanBeforeUnload);
    expect(cleanBeforeUnload.defaultPrevented).toBe(false);
  });

  it('SPA dirty-leave guard (avateam:before-navigate) отменяет переход при отказе и снимает слушатель при размонтировании (TEAM-014)', async () => {
    const { element, editorRef, app } = renderManual(false);
    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Исходный текст'));

    const confirmSpy = vi.spyOn(window, 'confirm');

    // Без правок confirm не вызывается и переход не блокируется.
    const cleanNav = new CustomEvent('avateam:before-navigate', { cancelable: true });
    window.dispatchEvent(cleanNav);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(cleanNav.defaultPrevented).toBe(false);

    // Вносим правку → dirty === true.
    const searchBtn = [...element.querySelectorAll('button')].find((b) => b.title === 'Поиск и замена')!;
    searchBtn.click();
    await vi.waitFor(() => expect(element.querySelector('input[placeholder="Найти"]')).toBeTruthy());
    const findInput = element.querySelector<HTMLInputElement>('input[placeholder="Найти"]')!;
    const replaceInput = element.querySelector<HTMLInputElement>('input[placeholder="Заменить на"]')!;
    findInput.value = 'Исходный';
    findInput.dispatchEvent(new Event('input', { bubbles: true }));
    replaceInput.value = 'Черновик';
    replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
    const replaceBtn = [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Заменить всё')!;
    replaceBtn.click();

    // Отказ пользователя отменяет переход.
    confirmSpy.mockReturnValueOnce(false);
    const blockedNav = new CustomEvent('avateam:before-navigate', { cancelable: true });
    window.dispatchEvent(blockedNav);
    expect(confirmSpy).toHaveBeenCalledWith('Есть несохранённые изменения в статье. Уйти без сохранения?');
    expect(blockedNav.defaultPrevented).toBe(true);

    // Подтверждение пользователя пропускает переход.
    confirmSpy.mockReturnValueOnce(true);
    const allowedNav = new CustomEvent('avateam:before-navigate', { cancelable: true });
    window.dispatchEvent(allowedNav);
    expect(allowedNav.defaultPrevented).toBe(false);

    // После сохранения dirty === false, confirm не вызывается.
    await editorRef.value!.saveNow();
    confirmSpy.mockClear();
    const afterSaveNav = new CustomEvent('avateam:before-navigate', { cancelable: true });
    window.dispatchEvent(afterSaveNav);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(afterSaveNav.defaultPrevented).toBe(false);

    // Размонтирование снимает слушатель.
    replaceBtn.click();
    app.unmount();
    element.remove();
    mounts.pop();
    confirmSpy.mockClear();
    const afterUnmountNav = new CustomEvent('avateam:before-navigate', { cancelable: true });
    window.dispatchEvent(afterUnmountNav);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(afterUnmountNav.defaultPrevented).toBe(false);
    confirmSpy.mockRestore();
  });
});
