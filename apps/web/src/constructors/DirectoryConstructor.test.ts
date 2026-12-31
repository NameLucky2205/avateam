// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { Directory, DirectoryDetail, DirectoryValue } from '../api';
import DirectoryConstructor from './DirectoryConstructor.vue';

const mocks = vi.hoisted(() => ({
  directories: vi.fn<() => Promise<Directory[]>>(),
  directory: vi.fn<(id: number) => Promise<DirectoryDetail>>(),
  createDirectory: vi.fn(),
  renameDirectory: vi.fn(),
  deleteDirectory: vi.fn(),
  addDirValue: vi.fn<(dirId: number, value: string, color?: string | null) => Promise<DirectoryValue>>(),
  updateDirValue: vi.fn(),
  deleteDirValue: vi.fn<(id: number) => Promise<{ ok: true }>>(),
  confirmAction: vi.fn(),
  openPromptDialog: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    directories: () => mocks.directories(),
    directory: (id: number) => mocks.directory(id),
    createDirectory: (name: string) => mocks.createDirectory(name),
    renameDirectory: (id: number, name: string) => mocks.renameDirectory(id, name),
    deleteDirectory: (id: number) => mocks.deleteDirectory(id),
    addDirValue: (dirId: number, value: string, color?: string | null) => mocks.addDirValue(dirId, value, color),
    updateDirValue: (id: number, body: { value?: string; color?: string | null }) => mocks.updateDirValue(id, body),
    deleteDirValue: (id: number) => mocks.deleteDirValue(id),
  },
}));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));
vi.mock('@/lib/confirm-dialog', () => ({ openPromptDialog: mocks.openPromptDialog }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const DIR_A: Directory = { id: 1, name: 'QA-TEST A', valueCount: 2 };
const DIR_B: Directory = { id: 2, name: 'QA-TEST B', valueCount: 1 };
const VALUES_A: DirectoryValue[] = [
  { id: 101, value: 'A-one', color: '#111111', position: 0 },
  { id: 102, value: 'A-two', color: '#222222', position: 1 },
];
const VALUES_B: DirectoryValue[] = [
  { id: 201, value: 'B-only', color: '#333333', position: 0 },
];

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

function mountView(): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(DirectoryConstructor) });
  app.mount(host);
}

function dirItem(name: string): HTMLLIElement {
  const item = [...host!.querySelectorAll<HTMLLIElement>('li[role="button"]')]
    .find((el) => el.textContent?.includes(name));
  if (!item) throw new Error(`Directory item not found: ${name}`);
  return item;
}

function renderedValueTexts(): string[] {
  return [...host!.querySelectorAll<HTMLInputElement>('ul.divide-y input:not([type="color"])')]
    .map((input) => input.value);
}

function activeTitle(): string {
  const cards = host!.querySelectorAll('h3, [data-slot="card-title"]');
  return cards[cards.length - 1]?.textContent?.trim() ?? '';
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.confirmAction.mockResolvedValue(true);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe('#558 — DirectoryConstructor: защита от гонок при быстром переключении справочников', () => {
  it('не показывает значения A под заголовком B, если ответ A пришёл позже ответа B', async () => {
    const reqA = deferred<DirectoryDetail>();
    const reqB = deferred<DirectoryDetail>();
    mocks.directories.mockResolvedValue([DIR_A, DIR_B]);
    mocks.directory.mockImplementation((id: number) => (id === 1 ? reqA.promise : reqB.promise));

    mountView();
    await flush();

    // Изначально выбран A, его запрос ещё в полёте; пользователь быстро переключается на B.
    dirItem('QA-TEST B').click();
    await flush();

    expect(activeTitle()).toBe('QA-TEST B');
    expect(renderedValueTexts()).toEqual([]);

    // Ответ для B приходит первым.
    reqB.resolve({ id: 2, name: 'QA-TEST B', values: VALUES_B });
    await flush();
    expect(activeTitle()).toBe('QA-TEST B');
    expect(renderedValueTexts()).toEqual(['B-only']);

    // Устаревший ответ для A приходит позже — список B не должен перезаписаться значениями A.
    reqA.resolve({ id: 1, name: 'QA-TEST A', values: VALUES_A });
    await flush();
    expect(activeTitle()).toBe('QA-TEST B');
    expect(renderedValueTexts()).toEqual(['B-only']);
  });

  it('очищает значения A сразу при переключении на B и игнорирует запоздалую ошибку A', async () => {
    const reqB = deferred<DirectoryDetail>();
    const reqA2 = deferred<DirectoryDetail>();
    let aCalls = 0;
    mocks.directories.mockResolvedValue([DIR_A, DIR_B]);
    mocks.directory.mockImplementation((id: number) => {
      if (id === 1) {
        aCalls += 1;
        return aCalls === 1
          ? Promise.resolve({ id: 1, name: 'QA-TEST A', values: VALUES_A })
          : reqA2.promise;
      }
      return reqB.promise;
    });

    mountView();
    await flush();
    expect(renderedValueTexts()).toEqual(['A-one', 'A-two']);

    // Повторно кликаем A (медленный запрос), затем сразу B.
    dirItem('QA-TEST A').click();
    await flush();
    dirItem('QA-TEST B').click();
    await flush();

    // Значения A сброшены сразу, пока B загружается.
    expect(renderedValueTexts()).toEqual([]);

    reqB.resolve({ id: 2, name: 'QA-TEST B', values: VALUES_B });
    await flush();
    expect(renderedValueTexts()).toEqual(['B-only']);

    // Запоздалая ошибка старого запроса A не очищает B и не показывает тост.
    reqA2.reject(new Error('network timeout A'));
    await flush();
    expect(renderedValueTexts()).toEqual(['B-only']);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('переключение A → B → A игнорирует устаревший первый ответ A после свежего второго ответа A', async () => {
    const reqA1 = deferred<DirectoryDetail>();
    const reqA2 = deferred<DirectoryDetail>();
    let aCalls = 0;
    mocks.directories.mockResolvedValue([DIR_A, DIR_B]);
    mocks.directory.mockImplementation((id: number) => {
      if (id === 1) {
        aCalls += 1;
        return aCalls === 1 ? reqA1.promise : reqA2.promise;
      }
      return Promise.resolve({ id: 2, name: 'QA-TEST B', values: VALUES_B });
    });

    mountView();
    await flush();
    dirItem('QA-TEST B').click();
    await flush();
    dirItem('QA-TEST A').click();
    await flush();

    reqA2.resolve({ id: 1, name: 'QA-TEST A', values: [{ id: 199, value: 'A-fresh', color: null, position: 0 }] });
    await flush();
    expect(renderedValueTexts()).toEqual(['A-fresh']);

    // Старый ответ reqA1 того же справочника A приходит позже и не перетирает свежие данные.
    reqA1.resolve({ id: 1, name: 'QA-TEST A', values: VALUES_A });
    await flush();
    expect(renderedValueTexts()).toEqual(['A-fresh']);
  });

  it('добавление значения в A и переключение на B до ответа не добавляет значение A в список B', async () => {
    const addReq = deferred<DirectoryValue>();
    mocks.directories.mockResolvedValue([DIR_A, DIR_B]);
    mocks.directory.mockImplementation((id: number) =>
      Promise.resolve(
        id === 1
          ? { id: 1, name: 'QA-TEST A', values: [...VALUES_A] }
          : { id: 2, name: 'QA-TEST B', values: [...VALUES_B] },
      ),
    );
    mocks.addDirValue.mockReturnValue(addReq.promise);

    mountView();
    await flush();
    expect(renderedValueTexts()).toEqual(['A-one', 'A-two']);

    const newValInput = host!.querySelector<HTMLInputElement>('input[aria-label="Новое значение справочника"]')!;
    newValInput.value = 'A-new';
    newValInput.dispatchEvent(new Event('input'));
    await nextTick();

    const addBtn = [...host!.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Значение'))!;
    addBtn.click();
    await flush();

    // До прихода ответа addDirValue переключаемся на B и начинаем вводить значение для B.
    dirItem('QA-TEST B').click();
    await flush();
    expect(renderedValueTexts()).toEqual(['B-only']);

    newValInput.value = 'B-draft';
    newValInput.dispatchEvent(new Event('input'));
    await nextTick();

    addReq.resolve({ id: 103, value: 'A-new', color: '#7f7f7f', position: 2 });
    await flush();

    // Список B и черновик ввода для B остались нетронутыми.
    expect(activeTitle()).toBe('QA-TEST B');
    expect(renderedValueTexts()).toEqual(['B-only']);
    expect(newValInput.value).toBe('B-draft');
    expect(mocks.directories).toHaveBeenCalledTimes(2);
  });

  it('удаление значения из A и переключение на B до ответа не трогает список B', async () => {
    const delReq = deferred<{ ok: true }>();
    mocks.directories.mockResolvedValue([DIR_A, DIR_B]);
    mocks.directory.mockImplementation((id: number) =>
      Promise.resolve(
        id === 1
          ? { id: 1, name: 'QA-TEST A', values: [...VALUES_A] }
          : { id: 2, name: 'QA-TEST B', values: [...VALUES_B] },
      ),
    );
    mocks.deleteDirValue.mockReturnValue(delReq.promise);

    mountView();
    await flush();

    const delBtn = host!.querySelector<HTMLButtonElement>('ul.divide-y li button')!;
    delBtn.click();
    await flush();

    dirItem('QA-TEST B').click();
    await flush();
    expect(renderedValueTexts()).toEqual(['B-only']);

    delReq.resolve({ ok: true });
    await flush();
    expect(renderedValueTexts()).toEqual(['B-only']);
  });
});
