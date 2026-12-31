// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, ref, type App } from 'vue';
import RecordPageEditor from './RecordPageEditor.vue';
import type { PageSource } from './page-source';
import { confirmDialogState, resetConfirmDialogs, resolveConfirmDialog } from '@/lib/confirm-dialog';

const { recordPageMock, fileBlobMock } = vi.hoisted(() => ({
  recordPageMock: vi.fn(),
  fileBlobMock: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    recordPage: recordPageMock,
    fileBlob: fileBlobMock,
  },
}));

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
  resetConfirmDialogs();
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

  it('SPA dirty-leave guard (avateam:before-navigate) открывает единый GlobalConfirmDialog (confirmAction), не зовёт window.confirm и снимает слушатель при размонтировании (TEAM-014)', async () => {
    const { element, editorRef, app } = renderManual(false);
    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Исходный текст'));

    const nativeConfirmSpy = vi.spyOn(window, 'confirm');

    type NavGuard = () => Promise<boolean>;
    function dispatchBeforeNavigate() {
      const guards: NavGuard[] = [];
      const ev = new CustomEvent<{ waitFor: (g: Promise<boolean> | NavGuard) => void }>('avateam:before-navigate', {
        cancelable: true,
        detail: {
          waitFor(guard) {
            guards.push(typeof guard === 'function' ? guard : () => guard);
          },
        },
      });
      window.dispatchEvent(ev);
      const allowedPromise = (async () => {
        if (ev.defaultPrevented) return false;
        for (const guard of guards) {
          if (!(await guard())) return false;
        }
        return true;
      })();
      return { ev, guards, allowedPromise };
    }

    // Без правок диалог подтверждения не открывается и переход не блокируется.
    const cleanNav = dispatchBeforeNavigate();
    expect(cleanNav.guards).toHaveLength(0);
    expect(confirmDialogState.current).toBeNull();
    expect(await cleanNav.allowedPromise).toBe(true);
    expect(nativeConfirmSpy).not.toHaveBeenCalled();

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

    // Отказ пользователя в GlobalConfirmDialog отменяет переход.
    const blockedNav = dispatchBeforeNavigate();
    expect(blockedNav.guards).toHaveLength(1);
    await vi.waitFor(() => expect(confirmDialogState.current?.kind).toBe('confirm'));
    expect(confirmDialogState.current?.title).toBe('Уйти со страницы без сохранения?');
    expect(confirmDialogState.current?.confirmLabel).toBe('Уйти без сохранения');
    if (confirmDialogState.current?.kind === 'confirm') {
      expect(confirmDialogState.current.destructive).toBe(true);
    }
    resolveConfirmDialog(false);
    expect(await blockedNav.allowedPromise).toBe(false);
    expect(nativeConfirmSpy).not.toHaveBeenCalled();

    // Подтверждение пользователя в GlobalConfirmDialog пропускает переход.
    const allowedNav = dispatchBeforeNavigate();
    expect(allowedNav.guards).toHaveLength(1);
    await vi.waitFor(() => expect(confirmDialogState.current?.kind).toBe('confirm'));
    resolveConfirmDialog(true);
    expect(await allowedNav.allowedPromise).toBe(true);
    expect(nativeConfirmSpy).not.toHaveBeenCalled();

    // Событие без detail.waitFor безопасно отменяется без нативного window.confirm.
    const bareNav = new CustomEvent('avateam:before-navigate', { cancelable: true });
    window.dispatchEvent(bareNav);
    expect(bareNav.defaultPrevented).toBe(true);
    expect(nativeConfirmSpy).not.toHaveBeenCalled();

    // После сохранения dirty === false, диалог не открывается.
    await editorRef.value!.saveNow();
    const afterSaveNav = dispatchBeforeNavigate();
    expect(afterSaveNav.guards).toHaveLength(0);
    expect(confirmDialogState.current).toBeNull();
    expect(await afterSaveNav.allowedPromise).toBe(true);

    // Размонтирование снимает слушатель.
    replaceBtn.click();
    app.unmount();
    element.remove();
    mounts.pop();
    const afterUnmountNav = dispatchBeforeNavigate();
    expect(afterUnmountNav.guards).toHaveLength(0);
    expect(confirmDialogState.current).toBeNull();
    expect(await afterUnmountNav.allowedPromise).toBe(true);
    expect(nativeConfirmSpy).not.toHaveBeenCalled();
    nativeConfirmSpy.mockRestore();
  });
});

describe('гонка переключения A → B → C во время await save() (#501)', () => {
  it('устаревший load(B) после завершения save(A) не уничтожает редактор C и не подменяет activeSource', async () => {
    let resolveSaveA!: (value: { updatedAt: string | null }) => void;
    const saveAPromise = new Promise<{ updatedAt: string | null }>((resolve) => { resolveSaveA = resolve; });

    const srcA: PageSource = {
      key: 'record:A',
      load: vi.fn(async () => ({ content: '<p>Текст A</p>', updatedAt: null })),
      save: vi.fn(() => saveAPromise),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };
    const srcB: PageSource = {
      key: 'record:B',
      load: vi.fn(async () => ({ content: '<p>Текст B</p>', updatedAt: null })),
      save: vi.fn(async () => ({ updatedAt: null })),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };
    const srcC: PageSource = {
      key: 'record:C',
      load: vi.fn(async () => ({ content: '<p>Текст C</p>', updatedAt: null })),
      save: vi.fn(async () => ({ updatedAt: '2026-12-30T10:00:00Z' })),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };

    const currentSource = ref<PageSource>(srcA);
    const editorRef = ref<{ saveNow: () => Promise<boolean> } | null>(null);
    const element = document.createElement('div');
    document.body.append(element);
    const app = createApp({
      render: () => h(RecordPageEditor, { ref: editorRef, source: currentSource.value }),
    });
    app.mount(element);
    mounts.push({ app, element });

    // 1. Открываем A и вносим правку через «Поиск и замена», чтобы dirty === true.
    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Текст A'));
    const searchBtn = [...element.querySelectorAll('button')].find((b) => b.title === 'Поиск и замена')!;
    searchBtn.click();
    await vi.waitFor(() => expect(element.querySelector('input[placeholder="Найти"]')).toBeTruthy());
    const findInput = element.querySelector<HTMLInputElement>('input[placeholder="Найти"]')!;
    const replaceInput = element.querySelector<HTMLInputElement>('input[placeholder="Заменить на"]')!;
    findInput.value = 'Текст A';
    findInput.dispatchEvent(new Event('input', { bubbles: true }));
    replaceInput.value = 'Правка A';
    replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
    const replaceBtn = [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Заменить всё')!;
    replaceBtn.click();

    // 2. Переключаемся A → B: запускается await save() для A (подвисает в сети).
    currentSource.value = srcB;
    await vi.waitFor(() => expect(srcA.save).toHaveBeenCalledOnce());

    // 3. Пока save(A) ещё не завершился, быстро переключаемся B → C.
    currentSource.value = srcC;
    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Текст C'));

    // 4. Теперь save(A) завершается — устаревший load(B) обязан сразу выйти.
    resolveSaveA({ updatedAt: '2026-12-30T09:59:00Z' });
    await new Promise((r) => setTimeout(r, 20));

    expect(srcB.load).not.toHaveBeenCalled();
    expect(element.querySelector('.tiptap')?.textContent).toContain('Текст C');

    // 5. Правка и сохранение C должны уйти в srcC.save, а не в srcB.save.
    findInput.value = 'Текст C';
    findInput.dispatchEvent(new Event('input', { bubbles: true }));
    replaceInput.value = 'Правка C';
    replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
    replaceBtn.click();

    await editorRef.value!.saveNow();
    expect(srcC.save).toHaveBeenCalledOnce();
    expect(srcC.save).toHaveBeenCalledWith(expect.stringContaining('Правка C'));
    expect(srcB.save).not.toHaveBeenCalled();
  });
});

describe('копирование описания родителя с картинками (#692)', () => {
  it('преобразует канонические адреса /api/files/... в blob сразу при вставке и сохраняет обратно канонически', async () => {
    const key = 'c'.repeat(64);
    recordPageMock.mockReset();
    fileBlobMock.mockReset();
    recordPageMock.mockResolvedValue({
      recordId: 100,
      content: `<p>От родителя</p><img src="/api/files/${key}" alt="схема">`,
      updatedAt: null,
      updatedBy: null,
    });
    fileBlobMock.mockResolvedValue(new Blob(['img'], { type: 'image/png' }));

    const source: PageSource = {
      key: 'child:101',
      load: async () => ({ content: '', updatedAt: null }),
      save: vi.fn(async () => ({ updatedAt: '2026-12-30T11:00:00Z' })),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };
    const editorRef = ref<{ saveNow: () => Promise<boolean> } | null>(null);
    const element = document.createElement('div');
    document.body.append(element);
    const app = createApp({
      render: () => h(RecordPageEditor, {
        ref: editorRef,
        source,
        parentId: 100,
        parentTitle: 'Родительская задача',
      }),
    });
    app.mount(element);
    mounts.push({ app, element });

    await vi.waitFor(() => {
      const btn = [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Вставить копию');
      expect(btn).toBeTruthy();
    });

    const copyBtn = [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Вставить копию')!;
    copyBtn.click();

    await vi.waitFor(() => expect(confirmDialogState.current?.kind).toBe('confirm'));
    resolveConfirmDialog(true);

    await vi.waitFor(() => {
      const img = element.querySelector<HTMLImageElement>('.tiptap img');
      expect(img).toBeTruthy();
      expect(img!.getAttribute('src')).toMatch(/^blob:/);
    });
    expect(fileBlobMock).toHaveBeenCalledWith(key);

    await editorRef.value!.saveNow();
    expect(source.save).toHaveBeenCalledWith(expect.stringContaining(`/api/files/${key}`));
    expect(source.save).not.toHaveBeenCalledWith(expect.stringContaining('blob:'));
  });
});

describe('отмена удаления картинки Ctrl+Z (#691)', () => {
  it('не отзывает blob-ссылку после сохранения удаления и корректно сохраняет картинку после Undo', async () => {
    const key = 'd'.repeat(64);
    const { element, source } = render({ showFilePicker: true });
    await vi.waitFor(() => expect(element.querySelector('input[type=file]')).toBeTruthy());

    const input = element.querySelector<HTMLInputElement>('input[type=file]')!;
    vi.mocked(source.uploadImage).mockResolvedValueOnce({ key, filename: 'shot.png' });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

    vi.useFakeTimers();
    Object.defineProperty(input, 'files', { value: [new File(['png'], 'shot.png', { type: 'image/png' })], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(1300);

    expect(source.save).toHaveBeenCalledTimes(1);
    const insertedSrc = element.querySelector<HTMLImageElement>('.tiptap img')?.getAttribute('src');
    expect(insertedSrc).toMatch(/^blob:/);

    // Удаляем картинку, выбирая её через кнопку «Отменить» после удаления, а сначала очищаем документ.
    const undoBtn = [...element.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Отменить')!;
    const redoBtn = [...element.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Вернуть')!;
    expect(undoBtn).toBeTruthy();
    expect(redoBtn).toBeTruthy();

    // Шаг 1: отменяем вставку картинки (картинки больше нет в документе) и дожидаемся автосохранения.
    undoBtn.click();
    await vi.advanceTimersByTimeAsync(1300);
    expect(source.save).toHaveBeenCalledTimes(2);
    expect(vi.mocked(source.save).mock.calls[1]![0]).not.toContain(`/api/files/${key}`);
    // Ссылка не должна быть отозвана, пока редактор жив и хранит историю Undo/Redo.
    expect(revokeSpy).not.toHaveBeenCalledWith(insertedSrc);

    // Шаг 2: возвращаем картинку из истории (Redo) — та же blob-ссылка остаётся живой и сохраняется канонически.
    redoBtn.click();
    await vi.advanceTimersByTimeAsync(1300);
    expect(element.querySelector<HTMLImageElement>('.tiptap img')?.getAttribute('src')).toBe(insertedSrc);
    expect(source.save).toHaveBeenCalledTimes(3);
    const restoredSaved = vi.mocked(source.save).mock.calls[2]![0];
    expect(restoredSaved).toContain(`/api/files/${key}`);
    expect(restoredSaved).not.toContain('blob:');

    // При размонтировании blob-ссылка освобождается.
    const mounted = mounts.pop()!;
    mounted.app.unmount();
    mounted.element.remove();
    expect(revokeSpy).toHaveBeenCalledWith(insertedSrc);
    revokeSpy.mockRestore();
  });
});

describe('закрытие или смена документа во время активного автосохранения (#690)', () => {
  async function editViaSearch(element: HTMLElement, fromText: string, toText: string) {
    let findInput = element.querySelector<HTMLInputElement>('input[placeholder="Найти"]');
    if (!findInput) {
      const searchBtn = [...element.querySelectorAll('button')].find((b) => b.title === 'Поиск и замена')!;
      searchBtn.click();
      await vi.waitFor(() => expect(element.querySelector('input[placeholder="Найти"]')).toBeTruthy());
      findInput = element.querySelector<HTMLInputElement>('input[placeholder="Найти"]')!;
    }
    const replaceInput = element.querySelector<HTMLInputElement>('input[placeholder="Заменить на"]')!;
    findInput.value = fromText;
    findInput.dispatchEvent(new Event('input', { bubbles: true }));
    replaceInput.value = toText;
    replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
    const replaceBtn = [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Заменить всё')!;
    replaceBtn.click();
  }

  it('при размонтировании во время активного PUT отправляет вторую правку следом в ту же запись', async () => {
    let resolveFirst!: (val: { updatedAt: string | null }) => void;
    const firstSave = new Promise<{ updatedAt: string | null }>((resolve) => { resolveFirst = resolve; });
    const savedPayloads: string[] = [];
    const source: PageSource = {
      key: 'rec:690-unmount',
      load: async () => ({ content: '<p>База</p>', updatedAt: null }),
      save: vi.fn((html: string) => {
        savedPayloads.push(html);
        return savedPayloads.length === 1 ? firstSave : Promise.resolve({ updatedAt: '2026-12-30T12:00:00Z' });
      }),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };

    const element = document.createElement('div');
    document.body.append(element);
    const app = createApp({ render: () => h(RecordPageEditor, { source }) });
    app.mount(element);
    mounts.push({ app, element });

    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('База'));

    vi.useFakeTimers();
    await editViaSearch(element, 'База', 'Первая правка');
    await vi.advanceTimersByTimeAsync(1250);
    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0]).toContain('Первая правка');

    // Пока первый запрос ещё висит, вносим вторую правку и сразу размонтируем редактор.
    await editViaSearch(element, 'Первая правка', 'Первая правка + Вторая правка');
    const mounted = mounts.pop()!;
    mounted.app.unmount();
    mounted.element.remove();

    // Первый запрос завершается — следом обязан улететь сохранённый снимок со второй правкой.
    resolveFirst({ updatedAt: '2026-12-30T11:59:00Z' });
    vi.useRealTimers();
    await vi.waitFor(() => expect(savedPayloads).toHaveLength(2));
    expect(savedPayloads[1]).toContain('Вторая правка');
  });

  it('saveNow() во время активного PUT дожидается завершения первого запроса и отправляет свежую правку', async () => {
    let resolveFirst!: (val: { updatedAt: string | null }) => void;
    const firstSave = new Promise<{ updatedAt: string | null }>((resolve) => { resolveFirst = resolve; });
    const savedPayloads: string[] = [];
    const source: PageSource = {
      key: 'rec:690-savenow',
      load: async () => ({ content: '<p>Начало</p>', updatedAt: null }),
      save: vi.fn((html: string) => {
        savedPayloads.push(html);
        return savedPayloads.length === 1 ? firstSave : Promise.resolve({ updatedAt: '2026-12-30T12:05:00Z' });
      }),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };

    const editorRef = ref<{ saveNow: () => Promise<boolean> } | null>(null);
    const element = document.createElement('div');
    document.body.append(element);
    const app = createApp({ render: () => h(RecordPageEditor, { ref: editorRef, source }) });
    app.mount(element);
    mounts.push({ app, element });

    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Начало'));

    vi.useFakeTimers();
    await editViaSearch(element, 'Начало', 'Правка 1');
    await vi.advanceTimersByTimeAsync(1250);
    expect(savedPayloads).toHaveLength(1);

    await editViaSearch(element, 'Правка 1', 'Правка 1 + Правка 2');
    const flushPromise = editorRef.value!.saveNow();
    expect(savedPayloads).toHaveLength(1);

    resolveFirst({ updatedAt: '2026-12-30T12:01:00Z' });
    const ok = await flushPromise;
    expect(ok).toBe(true);
    expect(savedPayloads).toHaveLength(2);
    expect(savedPayloads[1]).toContain('Правка 2');
  });

  it('при смене документа A → B во время активного PUT досылает свежую правку в A и открывает B', async () => {
    let resolveFirst!: (val: { updatedAt: string | null }) => void;
    const firstSave = new Promise<{ updatedAt: string | null }>((resolve) => { resolveFirst = resolve; });
    const savedA: string[] = [];
    const srcA: PageSource = {
      key: 'rec:690-A',
      load: async () => ({ content: '<p>Запись A</p>', updatedAt: null }),
      save: vi.fn((html: string) => {
        savedA.push(html);
        return savedA.length === 1 ? firstSave : Promise.resolve({ updatedAt: '2026-12-30T12:10:00Z' });
      }),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };
    const srcB: PageSource = {
      key: 'rec:690-B',
      load: async () => ({ content: '<p>Запись B</p>', updatedAt: null }),
      save: vi.fn(async () => ({ updatedAt: null })),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };

    const currentSource = ref<PageSource>(srcA);
    const element = document.createElement('div');
    document.body.append(element);
    const app = createApp({ render: () => h(RecordPageEditor, { source: currentSource.value }) });
    app.mount(element);
    mounts.push({ app, element });

    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Запись A'));

    vi.useFakeTimers();
    await editViaSearch(element, 'Запись A', 'Правка A1');
    await vi.advanceTimersByTimeAsync(1250);
    expect(savedA).toHaveLength(1);

    await editViaSearch(element, 'Правка A1', 'Правка A1 + A2');
    currentSource.value = srcB;
    vi.useRealTimers();
    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Запись B'));

    resolveFirst({ updatedAt: '2026-12-30T12:09:00Z' });
    await vi.waitFor(() => expect(savedA).toHaveLength(2));
    expect(savedA[1]).toContain('A2');
    expect(srcB.save).not.toHaveBeenCalled();
  });

  it('правка, набранная во время load() await save(), досылается в документ A и не оставляет saveTimer на документе B', async () => {
    let resolveFirst!: (val: { updatedAt: string | null }) => void;
    const firstSave = new Promise<{ updatedAt: string | null }>((resolve) => { resolveFirst = resolve; });
    const savedA: string[] = [];
    const srcA: PageSource = {
      key: 'rec:trailing-A',
      load: async () => ({ content: '<p>Документ A</p>', updatedAt: null }),
      save: vi.fn((html: string) => {
        savedA.push(html);
        return savedA.length === 1 ? firstSave : Promise.resolve({ updatedAt: '2026-12-30T12:15:00Z' });
      }),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };
    const srcB: PageSource = {
      key: 'rec:trailing-B',
      load: async () => ({ content: '<p>Документ B</p>', updatedAt: null }),
      save: vi.fn(async () => ({ updatedAt: null })),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };

    const currentSource = ref<PageSource>(srcA);
    const element = document.createElement('div');
    document.body.append(element);
    const app = createApp({ render: () => h(RecordPageEditor, { source: currentSource.value }) });
    app.mount(element);
    mounts.push({ app, element });

    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Документ A'));

    vi.useFakeTimers();
    // 1. Вносим первую правку в A (таймер автосохранения ещё не сработал).
    await editViaSearch(element, 'Документ A', 'Правка A1');
    expect(savedA).toHaveLength(0);

    // 2. Переключаемся A → B: load(B) запускает await save() для A.
    currentSource.value = srcB;
    await Promise.resolve();
    await Promise.resolve();
    await vi.waitFor(() => expect(savedA).toHaveLength(1));
    expect(savedA[0]).toContain('Правка A1');

    // 3. Пока await save() ещё в полёте, вводим дополнительную правку в A и
    // прокручиваем таймер, чтобы saveTimer успел сработать (и затем перевзвестись в finally).
    await editViaSearch(element, 'Правка A1', 'Правка A1 + Хвост');
    await vi.advanceTimersByTimeAsync(1300);
    expect(savedA).toHaveLength(1);

    // 4. Завершаем первый PUT: load(B) обязан погасить перевзведённый saveTimer,
    // дослать «Хвост» в A и открыть документ B без ложного сохранения B.
    resolveFirst({ updatedAt: '2026-12-30T12:14:00Z' });
    await vi.advanceTimersByTimeAsync(50);

    expect(savedA).toHaveLength(2);
    expect(savedA[1]).toContain('Хвост');
    expect(element.querySelector('.tiptap')?.textContent).toContain('Документ B');

    // 5. Спустя несколько секунд таймер от A НЕ срабатывает на документе B.
    await vi.advanceTimersByTimeAsync(3000);
    expect(srcB.save).not.toHaveBeenCalled();
  });

  it('синхронное исключение из не-async src.save() не заклинивает inFlightSave и позволяет сохранить следующую правку', async () => {
    let calls = 0;
    const source: PageSource = {
      key: 'rec:sync-throw',
      load: async () => ({ content: '<p>Исходный</p>', updatedAt: null }),
      save: vi.fn((_html: string) => {
        calls += 1;
        if (calls === 1) throw new Error('Синхронный сбой');
        return Promise.resolve({ updatedAt: '2026-12-30T12:20:00Z' });
      }),
      saveOnLeave: vi.fn(() => true),
      uploadImage: vi.fn(),
    };

    const editorRef = ref<{ saveNow: () => Promise<boolean>; saving: boolean } | null>(null);
    const element = document.createElement('div');
    document.body.append(element);
    const app = createApp({ render: () => h(RecordPageEditor, { ref: editorRef, source }) });
    app.mount(element);
    mounts.push({ app, element });

    await vi.waitFor(() => expect(element.querySelector('.tiptap')?.textContent).toContain('Исходный'));
    await editViaSearch(element, 'Исходный', 'Попытка 1');

    const firstOk = await editorRef.value!.saveNow();
    expect(firstOk).toBe(false);
    expect(editorRef.value!.saving).toBe(false);

    // Повторное сохранение должно пройти, а не застрять из-за не сброшенного inFlightSave.
    const secondOk = await editorRef.value!.saveNow();
    expect(secondOk).toBe(true);
    expect(source.save).toHaveBeenCalledTimes(2);
  });
});
