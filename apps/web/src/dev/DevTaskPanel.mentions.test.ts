// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, reactive, type App } from 'vue';
import DevTaskPanel from './DevTaskPanel.vue';

const { addComment, record } = vi.hoisted(() => ({
  addComment: vi.fn().mockResolvedValue({}),
  record: vi.fn().mockResolvedValue({ id: 60656, title: 'Задача', data: {}, actions: [], assignees: [], statusKey: 'new', placements: [] }),
}));
vi.mock('../api', () => ({ api: {
  record,
  recordChildren: vi.fn().mockResolvedValue([]), recordAttachments: vi.fn().mockResolvedValue([]),
  recordChanges: vi.fn().mockResolvedValue([]), recordTokens: vi.fn().mockResolvedValue(null),
  recordGit: vi.fn().mockResolvedValue(null),
  users: vi.fn().mockResolvedValue([
    { id: 1, login: 'sergey', name: 'Сергей', kind: 'staff', status: 'active', type: 'user' },
    { id: 2, login: 'anna', name: 'Анна', kind: 'staff', status: 'active', type: 'user' },
  ]), boards: { list: vi.fn().mockResolvedValue([]) }, addComment,
} }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 1, role: 'admin' } } }));
vi.mock('../tags', () => ({ tagStyle: () => ({}) }));
vi.mock('../time/TimeSpentCard.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPageEditor.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPresence.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
let app: App;
let host: HTMLDivElement;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
async function mount() {
  addComment.mockClear();
  host = document.createElement('div'); document.body.append(host);
  app = createApp(DevTaskPanel, { recordId: 60656 }); app.mount(host); await flush();
}
async function input(text: string) {
  const field = host.querySelector<HTMLTextAreaElement>('textarea')!;
  field.value = text; field.setSelectionRange(text.length, text.length);
  field.dispatchEvent(new Event('input', { bubbles: true })); await nextTick(); return field;
}
afterEach(() => { app?.unmount(); host?.remove(); });
describe('упоминания в карточке разработки', () => {
  it('наблюдателю оставляет ленту, но не предлагает комментарий, файл или связь', async () => {
    record.mockResolvedValueOnce({ id: 60656, title: 'Задача', data: {}, actions: [], assignees: [], statusKey: 'new', placements: [],
      rights: { comment: false, edit: false, changeStatus: false, addChild: false, readOnlyReason: 'Доступно только чтение' } });
    await mount();
    expect(host.textContent).toContain('Только просмотр');
    expect(host.querySelector('textarea[aria-label="Комментарий"]')).toBeNull();
    expect(host.querySelector('input[type="file"]')).toBeNull();
    expect(host.textContent).not.toContain('Прикрепить файлы');
    expect(host.textContent).not.toContain('+ Добавить связь');
    expect(addComment).not.toHaveBeenCalled();
  });
  it('при отзыве права не отправляет комментарий из уже открытого поля и сохраняет черновик', async () => {
    const rights = reactive({ comment: true });
    record.mockResolvedValueOnce({ id: 60656, title: 'Задача', data: {}, actions: [], assignees: [], statusKey: 'new', placements: [], rights });
    await mount();
    const field = await input('Не потерять черновик');
    rights.comment = false;
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await nextTick();
    expect(addComment).not.toHaveBeenCalled();
    expect(host.querySelector('textarea[aria-label="Комментарий"]')).toBeNull();
    rights.comment = true;
    await nextTick();
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Комментарий"]')?.value).toBe('Не потерять черновик');
  });
  it('по @Сергей показывает человека, выбор мышью вставляет логин', async () => {
    await mount(); const field = await input('@Сергей');
    const option = host.querySelector<HTMLButtonElement>('[role=option]');
    expect(option?.textContent).toContain('Сергей');
    option!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); await nextTick();
    expect(field.value).toBe('@sergey '); expect(addComment).not.toHaveBeenCalled();
  });
  it('Enter сначала выбирает человека, а следующий Enter отправляет комментарий', async () => {
    await mount(); const field = await input('@');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await nextTick();
    expect(field.value).toBe('@anna '); expect(addComment).not.toHaveBeenCalled();
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await flush();
    expect(addComment).toHaveBeenCalledWith(60656, '@anna');
  });
  it('вставляет упоминание в середину текста, сохраняя хвост', async () => {
    await mount(); const field = await input('Привет @Сергей, посмотри');
    field.setSelectionRange(14, 14);
    field.dispatchEvent(new Event('input', { bubbles: true })); await nextTick();
    host.querySelector<HTMLButtonElement>('[role=option]')!.click(); await nextTick();
    expect(field.value).toBe('Привет @sergey , посмотри');
  });
  it('Escape закрывает список без отправки, Shift+Enter не отправляет', async () => {
    await mount(); const field = await input('@');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await nextTick();
    expect(host.querySelector('[role=listbox]')).toBeNull();
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
    expect(addComment).not.toHaveBeenCalled();
  });
  it('нет совпадений и адрес почты не открывают список', async () => {
    await mount(); await input('@Никогонет');
    expect(host.querySelector('[role=listbox]')).toBeNull();
    await input('mail@sergey');
    expect(host.querySelector('[role=listbox]')).toBeNull();
  });
  it('ошибка отправки сохраняет текст, повторный Enter не дублирует запрос', async () => {
    await mount(); const field = await input('Проверь @sergey');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    let reject!: (reason: Error) => void;
    addComment.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(addComment).toHaveBeenCalledTimes(1);
    reject(new Error('Нет связи')); await flush();
    expect(field.value).toBe('Проверь @sergey');
  });

});
