// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, createApp, defineComponent, h, nextTick, reactive, type App } from 'vue';
import DevQuickCard from './DevQuickCard.vue';

const { quickCard, upload, toastError } = vi.hoisted(() => ({ quickCard: vi.fn(), upload: vi.fn(), toastError: vi.fn() }));
vi.mock('../api', () => ({ api: { boards: { quickCard }, uploadRecordAttachment: upload } }));
vi.mock('../auth', () => ({ currentUser: computed(() => scope.userId == null ? null : { id: scope.userId }) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: toastError } }));
vi.mock('./AssigneePicker.vue', () => ({ default: defineComponent({
  props: ['selected'], emits: ['toggle'],
  setup: (props, { emit }) => () => h('div', [
    h('button', { 'data-assignee': '', onClick: () => emit('toggle', 81) }, JSON.stringify(props.selected)),
    h('button', { 'data-next-assignee': '', onClick: () => emit('toggle', 82) }, 'Другой исполнитель'),
  ]),
}) }));
vi.mock('../records/ImageMarkupDialog.vue', () => ({ __esModule: true, default: defineComponent({
  emits: ['finish'],
  setup: (_, { emit }) => () => h('button', {
    'data-finish': '', onClick: () => emit('finish', new File(['edited'], 'safe.png', { type: 'image/png' })),
  }, 'Применить пометки'),
}) }));
let app: App;
let host: HTMLDivElement;
const scope = reactive({ userId: 7 as number | null, projectId: 12 as number | null, boardId: 3, columnId: 5 });
function mount(): void {
  app = createApp(defineComponent({ setup: () => () => h(DevQuickCard, {
    projectId: scope.projectId, boardId: scope.boardId, columnId: scope.columnId, users: [],
  }) }));
  app.mount(host);
}
function input(text: string): void {
  const title = host.querySelector('textarea')!;
  title.value = text;
  title.dispatchEvent(new Event('input'));
}
async function openForm(): Promise<HTMLTextAreaElement> {
  button('Задача').click(); await nextTick();
  return host.querySelector('textarea')!;
}
async function reload(): Promise<HTMLTextAreaElement> {
  app.unmount();
  mount();
  return openForm();
}
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
function button(text: string): HTMLButtonElement {
  return [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
}
async function fill(): Promise<void> {
  button('Задача').click(); await nextTick();
  const title = host.querySelector('textarea')!;
  title.value = 'Новая задача'; title.dispatchEvent(new Event('input'));
  host.querySelector<HTMLButtonElement>('[data-assignee]')!.click();
  const date = host.querySelector<HTMLInputElement>('input[type=date]')!;
  date.value = '2026-10-01'; date.dispatchEvent(new Event('input'));
  await nextTick();
}
beforeEach(() => {
  quickCard.mockReset().mockResolvedValue({ recordId: 1 });
  upload.mockReset();
  toastError.mockReset();
  host = document.createElement('div'); document.body.append(host);
  Object.assign(scope, { userId: 7, projectId: 12, boardId: 3, columnId: 5 });
  localStorage.clear();
  mount();
});
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  app.unmount(); host.remove(); localStorage.clear();
});

describe('текст черновика новой задачи #158', () => {
  it('после закрытия и перезагрузки возвращает только текст, включая переносы и пробелы', async () => {
    await fill();
    const text = '  Что сделать?\nПроверить срок ';
    input(text);
    const paste = new Event('paste', { bubbles: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [new File(['secret'], 'note.txt')] } });
    host.querySelector('textarea')!.dispatchEvent(paste);
    await flush();
    expect(host.querySelector('li')?.textContent).toContain('note.txt');
    host.querySelector<HTMLButtonElement>('[aria-label="Закрыть форму"]')!.click(); await nextTick();
    expect(host.textContent).toContain('Черновик');
    expect((await openForm()).value).toBe(text);
    expect(host.querySelector('li')).toBeNull();
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem(localStorage.key(0)!)).toBe(text);
    expect((await reload()).value).toBe(text);
    expect(host.querySelector('[data-assignee]')!.textContent).toBe('[]');
    expect(host.querySelector<HTMLInputElement>('input[type=date]')!.value).toBe('');
    button('Сбросить черновик').click(); await nextTick();
    expect(localStorage.length).toBe(0);
    expect((await reload()).value).toBe('');
  });

  it('не теряет последнее изменение до следующего тика и при Escape', async () => {
    const title = await openForm();
    input('Последний символ!');
    title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect((await openForm()).value).toBe('Последний символ!');
    input('Сразу перезагрузить');
    expect((await reload()).value).toBe('Сразу перезагрузить');
    input('   ');
    expect(localStorage.length).toBe(0);
  });

  it('разделяет пользователей, проекты, доски и колонки, включая доску без проекта', async () => {
    await fill();
    for (const change of [{ userId: 9 }, { projectId: 18 }, { projectId: null }, { boardId: 14 }, { columnId: 6 }]) {
      const original = { ...scope };
      Object.assign(scope, change);
      await nextTick();
      expect(host.querySelector('textarea')).toBeNull();
      expect((await openForm()).value).toBe('');
      input('Другой черновик');
      Object.assign(scope, original);
      await nextTick();
      expect((await openForm()).value).toBe('Новая задача');
    }
    scope.userId = null; await nextTick();
    expect((await openForm()).value).toBe('');
    const drafts = localStorage.length;
    input('Текст гостя');
    expect(localStorage.length).toBe(drafts);
    expect((await reload()).value).toBe('');
  });

  it('сохраняет текст при ошибке создания и удаляет после успешного повтора', async () => {
    await fill();
    quickCard.mockRejectedValueOnce(new Error('Нет связи'));
    button('Создать').click(); await flush();
    expect((await reload()).value).toBe('Новая задача');
    button('Создать').click(); await flush();
    expect(localStorage.length).toBe(0);
    expect((await reload()).value).toBe('');
  });

  it('не стирает следующий текст, введённый до ответа на создание', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fill();
    button('Создать').click();
    input('Следующая задача');
    finish({ recordId: 1 }); await flush();
    expect(quickCard).toHaveBeenCalledWith(expect.objectContaining({ title: 'Новая задача' }));
    expect(host.querySelector('textarea')?.value).toBe('Следующая задача');
    expect(host.querySelector('[data-assignee]')!.textContent).toBe('[]');
    expect(host.querySelector<HTMLInputElement>('input[type=date]')!.value).toBe('');
    button('Создать').click(); await flush();
    expect(quickCard).toHaveBeenLastCalledWith({
      columnId: 5, title: 'Следующая задача', assigneeIds: [], dueAt: null,
    });
  });

  it('оставляет изменённый срок следующей задачи, независимо очищая выбранных ранее исполнителей', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fill(); button('Создать').click();
    input('Следующая');
    const date = host.querySelector<HTMLInputElement>('input[type=date]')!;
    date.value = '2026-10-12'; date.dispatchEvent(new Event('input'));
    finish({ recordId: 1 }); await flush();
    expect(date.value).toBe('2026-10-12');
    expect(host.querySelector('[data-assignee]')!.textContent).toBe('[]');
  });

  it('сохраняет новых исполнителей следующей задачи и сбрасывает старый срок', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fill(); button('Создать').click();
    input('Следующая');
    host.querySelector<HTMLButtonElement>('[data-assignee]')!.click();
    host.querySelector<HTMLButtonElement>('[data-next-assignee]')!.click();
    finish({ recordId: 1 }); await flush();
    expect(host.querySelector('[data-assignee]')!.textContent).toBe('[82]');
    expect(host.querySelector<HTMLInputElement>('input[type=date]')!.value).toBe('');
    expect(quickCard).toHaveBeenCalledWith(expect.objectContaining({ assigneeIds: [81] }));
  });

  it('сохраняет одноимённую задачу, заново введённую после возврата на доску', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fill(); button('Создать').click();
    const restored = await reload();
    input(''); input('Новая задача');
    finish({ recordId: 1 }); await flush();
    expect(restored.value).toBe('Новая задача');
    expect((await reload()).value).toBe('Новая задача');
  });

  it('не даёт отправить черновик повторно после возврата и сразу убирает отправленный текст', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fill(); button('Создать').click();
    const restored = await reload();
    expect(restored.value).toBe('Новая задача');
    const locked = button('Создать').disabled;
    restored.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    finish({ recordId: 1 }); await flush();
    expect(locked).toBe(true);
    expect(quickCard).toHaveBeenCalledOnce();
    expect(restored.value).toBe('');
    expect(localStorage.length).toBe(0);
  });

  it('возврат на исходную доску до успеха очищает текст в открытой форме без повторной перезагрузки', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fill(); button('Создать').click();
    scope.boardId = 8; await nextTick();
    await openForm(); input('Другая доска'); await nextTick();
    expect(button('Создать').disabled).toBe(false);
    scope.boardId = 3; await nextTick();
    const restored = await openForm();
    finish({ recordId: 1 }); await flush();
    expect(restored.value).toBe('');
    scope.boardId = 8; await nextTick();
    expect((await openForm()).value).toBe('Другая доска');
  });

  it('после ошибки в предыдущей форме разрешает повтор той же задачи', async () => {
    let fail!: (error: Error) => void;
    quickCard.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await fill(); button('Создать').click();
    const restored = await reload();
    fail(new Error('Нет связи')); await flush();
    expect(restored.value).toBe('Новая задача');
    expect(button('Создать').disabled).toBe(false);
    button('Создать').click(); await flush();
    expect(quickCard).toHaveBeenCalledTimes(2);
  });

  it('поздний успех очищает только отправленный черновик, даже если проект уже сменился', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fill();
    button('Создать').click();
    scope.projectId = 18; await nextTick();
    await openForm(); input('Другая задача');
    finish({ recordId: 1 }); await flush();
    expect(host.querySelector('textarea')?.value).toBe('Другая задача');
    expect((await reload()).value).toBe('Другая задача');
    scope.projectId = 12; await nextTick();
    expect((await openForm()).value).toBe('');
  });

  it.each([
    { change: { boardId: 8 }, uploaded: 1 },
    { change: { userId: 8 }, uploaded: 0 },
  ])('отправляет вложение только от автора задачи при смене $change', async ({ change, uploaded }) => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fill();
    const paste = new Event('paste', { bubbles: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [new File(['secret'], 'note.txt')] } });
    host.querySelector('textarea')!.dispatchEvent(paste);
    await flush();
    button('Создать').click();
    Object.assign(scope, change); await nextTick();
    finish({ recordId: 1 }); await flush();
    expect(upload).toHaveBeenCalledTimes(uploaded);
    expect(host.querySelector('textarea')).toBeNull();
    expect((await openForm()).value).toBe('');
    expect(host.querySelector('li')).toBeNull();
  });

  it('сохраняет новый текст после пересоздания формы до ответа сервера', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fill(); button('Создать').click();
    await reload(); input('Правка после перезагрузки');
    finish({ recordId: 1 }); await flush();
    expect(host.querySelector('textarea')?.value).toBe('Правка после перезагрузки');
    expect(button('Создать').disabled).toBe(false);
    expect((await reload()).value).toBe('Правка после перезагрузки');
  });

  it('не копирует в черновик заголовок авторизации или ссылку с токеном', async () => {
    await fill();
    for (const text of ['Authorization: Bearer abc', 'https://example.org/?token=abc']) {
      input(text);
      expect(localStorage.length).toBe(0);
      expect(host.querySelector('textarea')!.value).toBe(text);
    }
  });

  it('не мешает вводу и созданию при отключённом хранилище', async () => {
    const denied = () => { throw new Error('недоступно'); };
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied });
    await reload(); input('Без хранения'); await nextTick();
    expect(host.textContent).toContain('только до ухода с доски');
    button('Создать').click(); await flush();
    expect(quickCard).toHaveBeenCalledWith(expect.objectContaining({ title: 'Без хранения' }));
  });
});

describe('новая задача не наследует поля предыдущей', () => {
  it('после кнопки «Создать» повторное открытие начинает пустую задачу', async () => {
    await fill(); button('Создать').click(); await flush();
    expect(quickCard).toHaveBeenCalledWith(expect.objectContaining({ assigneeIds: [81], dueAt: expect.any(String) }));
    button('Задача').click(); await nextTick();
    expect(host.querySelector('[data-assignee]')!.textContent).toBe('[]');
    expect(host.querySelector<HTMLInputElement>('input[type=date]')!.value).toBe('');
  });
  it('Enter оставляет форму открытой, но очищает исполнителей и срок', async () => {
    await fill();
    host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(host.querySelector('textarea')!.value).toBe('');
    expect(host.querySelector('[data-assignee]')!.textContent).toBe('[]');
    expect(host.querySelector<HTMLInputElement>('input[type=date]')!.value).toBe('');
  });
  it('закрытие сбрасывает исполнителей и срок, ошибка сохранения сохраняет введённые поля', async () => {
    await fill(); quickCard.mockRejectedValueOnce(new Error('Нет связи'));
    button('Создать').click(); await flush();
    expect(host.querySelector('textarea')!.value).toBe('Новая задача');
    expect(host.querySelector('[data-assignee]')!.textContent).toBe('[81]');
    host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick(); button('Задача').click(); await nextTick();
    expect(host.querySelector('[data-assignee]')!.textContent).toBe('[]');
    expect(host.querySelector<HTMLInputElement>('input[type=date]')!.value).toBe('');
  });
  it('кнопка «Создать» не теряет снимок, вставленный до ответа сервера', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fill();
    button('Создать').click();
    const title = host.querySelector('textarea')!;
    const event = new Event('paste', { bubbles: true });
    Object.defineProperty(event, 'clipboardData', { value: {
      files: [new File(['raw'], 'raw.png', { type: 'image/png' })],
    } });
    title.dispatchEvent(event);
    await vi.waitFor(() => expect(host.querySelector('[data-finish]')).not.toBeNull());
    finish({ recordId: 1 });
    await flush();
    expect(host.querySelector('textarea')).toBe(title);
    expect(title.value).toBe('');
    button('Применить пометки').click();
    await flush();
    expect(host.querySelector('li')?.textContent).toContain('safe.png');
    title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(quickCard).toHaveBeenCalledOnce();
  });

  it('повторный Enter во время сохранения не создаёт дубль', async () => {
    let resolve!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    await fill();
    for (let i = 0; i < 2; i++) host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(quickCard).toHaveBeenCalledTimes(1);
    resolve({ recordId: 1 }); await flush();
  });
});

/*
 * Жучок №218: исполнитель по умолчанию — автор (ставит сервер), срок даёт спринт.
 * Форма отправляет выбранный день без времени — 23:59 по поясу организации
 * ставит сервер, — а без даты говорит, откуда возьмётся срок.
 */
describe('срок в быстром создании', () => {
  it('выбранный день уходит датой без времени', async () => {
    await fill(); button('Создать').click(); await flush();
    expect(quickCard).toHaveBeenCalledWith(expect.objectContaining({ dueAt: '2026-10-01' }));
  });
  it('доска без спринта: форма говорит, что срока не будет', async () => {
    button('Задача').click(); await nextTick();
    expect(host.textContent).toContain('Без даты — без срока: у доски нет даты окончания спринта.');
  });
  it('без даты и исполнителя задача уходит с пустыми полями — сервер подставит автора', async () => {
    button('Задача').click(); await nextTick();
    const title = host.querySelector('textarea')!;
    title.value = 'Мысль'; title.dispatchEvent(new Event('input')); await nextTick();
    button('Создать').click(); await flush();
    expect(quickCard).toHaveBeenCalledWith(expect.objectContaining({ assigneeIds: [], dueAt: null }));
  });
});

describe('вложения при сохранении и смене доски (#744, #745)', () => {
  it('#745: сбой загрузки вложения после смены доски показывает toast.error тому же автору', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    upload.mockRejectedValueOnce(new Error('HTTP 500'));

    await fill();
    const paste = new Event('paste', { bubbles: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [new File(['secret'], 'broken.txt')] } });
    host.querySelector('textarea')!.dispatchEvent(paste);
    await flush();

    button('Создать').click();
    // Переключаем доску до ответа создания и загрузки файла
    scope.boardId = 8;
    await nextTick();
    finish({ recordId: 99 });
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('broken.txt'));
  });

  it('#745: при смене пользователя во время сбоя загрузки toast чужому пользователю не показывается', async () => {
    let rejectUpload!: (err: Error) => void;
    upload.mockImplementationOnce(() => new Promise((_, reject) => { rejectUpload = reject; }));

    await fill();
    const paste = new Event('paste', { bubbles: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [new File(['secret'], 'private.txt')] } });
    host.querySelector('textarea')!.dispatchEvent(paste);
    await flush();

    button('Создать').click();
    await flush();
    scope.userId = 8;
    await nextTick();
    rejectUpload(new Error('HTTP 500'));
    await flush();

    expect(toastError).not.toHaveBeenCalled();
  });

  it('#744: вложение, убранное во время сохранения, не загружается в созданную задачу', async () => {
    let finish!: (value: { recordId: number }) => void;
    quickCard.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    upload.mockResolvedValue({});

    await fill();
    const paste = new Event('paste', { bubbles: true });
    Object.defineProperty(paste, 'clipboardData', {
      value: { files: [new File(['a'], 'secret-a.txt'), new File(['b'], 'ok-b.txt')] },
    });
    host.querySelector('textarea')!.dispatchEvent(paste);
    await flush();

    expect(host.querySelectorAll('li')).toHaveLength(2);
    button('Создать').click();
    await nextTick();

    // Убираем файл A, пока запрос создания задачи ещё в полёте
    const removeA = host.querySelector<HTMLButtonElement>('[aria-label="Убрать secret-a.txt"]')!;
    expect(removeA).not.toBeNull();
    removeA.click();
    await nextTick();

    finish({ recordId: 55 });
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(55, expect.objectContaining({ name: 'ok-b.txt' }));
  });

  it('#744: вложение B, убранное пока загружается A, не отправляется, а кнопка удаления A заблокирована во время его загрузки', async () => {
    let finishUploadA!: () => void;
    upload
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishUploadA = resolve; }))
      .mockResolvedValueOnce({});

    await fill();
    const paste = new Event('paste', { bubbles: true });
    Object.defineProperty(paste, 'clipboardData', {
      value: { files: [new File(['a'], 'first.txt'), new File(['b'], 'second.txt')] },
    });
    host.querySelector('textarea')!.dispatchEvent(paste);
    await flush();

    button('Создать').click();
    await flush();

    const removeFirst = host.querySelector<HTMLButtonElement>('[aria-label="Убрать first.txt"]')!;
    const removeSecond = host.querySelector<HTMLButtonElement>('[aria-label="Убрать second.txt"]')!;
    expect(removeFirst.disabled).toBe(true);
    expect(removeSecond.disabled).toBe(false);

    removeSecond.click();
    await nextTick();
    finishUploadA();
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(1, expect.objectContaining({ name: 'first.txt' }));
  });
});
