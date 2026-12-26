// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import TrashView from './TrashView.vue';
import { token } from './auth';

const mocks = vi.hoisted(() => ({ trash: vi.fn(), trashTypes: vi.fn(), restoreRecord: vi.fn(), confirmAction: vi.fn(), error: vi.fn(), success: vi.fn() }));
vi.mock('./auth', async () => ({ token: (await import('vue')).ref('test-session') }));
vi.mock('./api', () => ({ api: mocks }));
vi.mock('./lib/action-help', () => ({ confirmAction: mocks.confirmAction }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock('./records/record-detail', () => ({ formatDateTime: () => '12.12.2026' }));

let app: App;
let host: HTMLDivElement;
const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await nextTick(); };
const rows = [21, 22, 23].map(id => ({
  id, objectTypeKey: id === 23 ? 'deal' : 'task', objectTypeName: id === 23 ? 'Сделка' : 'Задача',
  title: id === 21 ? 'Подготовить' : 'Проверить', deletedByName: id === 21 ? 'Иван Пример' : null,
}));
async function mount() {
  token.value = 'test-session';
  mocks.trashTypes.mockResolvedValue([]);
  mocks.trash.mockResolvedValue(rows);
  mocks.restoreRecord.mockResolvedValue({ ok: true });
  mocks.confirmAction.mockResolvedValue(true);
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(TrashView);
  app.mount(host);
  await flush();
}
const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label))!;
const checkbox = (id: number) => host.querySelector<HTMLButtonElement>(`[aria-label="Выбрать №${id}"]`)!;
const isChecked = (el: HTMLElement | null) => el?.getAttribute('aria-checked') === 'true';
const pickType = async (label: string) => {
  const trigger = host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Тип записи"]')!;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  await flush();
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes(label));
  expect(option, `Опция типа «${label}» должна быть в списке`).toBeTruthy();
  option!.focus();
  option!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  await flush();
};
const search = async (q: string) => {
  const input = host.querySelector<HTMLInputElement>('input[type=search]')!;
  input.value = q;
  input.dispatchEvent(new Event('input'));
  await nextTick();
};
afterEach(() => { vi.useRealTimers(); app.unmount(); host.remove(); vi.resetAllMocks(); });

describe('Корзина', () => {
  const full = Array.from({ length: 200 }, (_, i) => ({ ...rows[0], id: i + 1, trashCursorAt: '2026-03-20T14:01:00.001567Z' }));
  it('запрашивает тип со следующей страницы и оставляет фильтры доступными без совпадений', async () => {
    mocks.trash.mockResolvedValueOnce(full).mockResolvedValueOnce([{ ...rows[2], id: 807 }]).mockResolvedValueOnce([]);
    mocks.trashTypes.mockResolvedValueOnce([{ key: 'task', name: 'Задача' }, { key: 'deal', name: 'Сделка' }]);
    await mount();
    expect(host.querySelector('select')).toBeNull();
    await pickType('Сделка');
    expect(mocks.trash).toHaveBeenLastCalledWith(200, undefined, { type: 'deal', q: '' });
    expect(checkbox(807)).not.toBeNull();
    vi.useFakeTimers();
    await search('Нет такого');
    await vi.advanceTimersByTimeAsync(350);
    expect(mocks.trash).toHaveBeenLastCalledWith(200, undefined, { type: 'deal', q: 'Нет такого' });
    expect(host.querySelector('input[type=search]')).not.toBeNull();
    expect(host.textContent).toContain('Ничего не найдено');
    expect(host.textContent).not.toContain('Корзина пуста');
  });

  it('отбрасывает запоздалый ответ и сохраняет запрос при повторе после ошибки', async () => {
    let finish!: (value: unknown) => void;
    mocks.trash.mockResolvedValueOnce(full).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(new Error('Ошибка поиска')).mockResolvedValueOnce([{ ...rows[1], id: 808 }]);
    await mount();
    vi.useFakeTimers();
    await search('старый');
    await vi.advanceTimersByTimeAsync(350);
    await search('AVA-8');
    await search('AVA-808');
    await vi.advanceTimersByTimeAsync(350);
    expect(mocks.trash).toHaveBeenCalledTimes(3);
    finish([rows[0]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(host.textContent).toContain('Ошибка поиска');
    expect(checkbox(21)).toBeNull();
    button('Обновить').click();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.trash).toHaveBeenLastCalledWith(200, undefined, { q: 'AVA-808', type: '' });
    expect(checkbox(808)).not.toBeNull();
  });

  it('передаёт фильтр вместе с точным курсором второй страницы', async () => {
    mocks.trash.mockResolvedValueOnce(full).mockResolvedValueOnce(full).mockResolvedValueOnce([{ ...rows[0], id: 902 }]);
    await mount();
    vi.useFakeTimers();
    await search('Подготовить');
    await vi.advanceTimersByTimeAsync(350);
    button('Загрузить ещё').click();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.trash).toHaveBeenLastCalledWith(200, { at: '2026-03-20T14:01:00.001567Z', id: 200 }, { q: 'Подготовить', type: '' });
    expect(checkbox(902)).not.toBeNull();
    expect(checkbox(1)).not.toBeNull();
  });
  it('убирает прежние результаты при выходе и не показывает поздний ответ', async () => {
    let finish!: (value: unknown) => void;
    mocks.trash.mockResolvedValueOnce(full).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await mount();
    vi.useFakeTimers();
    await search('Проверить');
    await vi.advanceTimersByTimeAsync(350);
    token.value = '';
    await nextTick();
    finish([rows[1]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(host.querySelectorAll('li')).toHaveLength(0);
    expect(host.querySelector('input[type=search]')).toBeNull();
  });

  it('показывает автора удаления, ищет по номеру и названию и фильтрует тип', async () => {
    await mount();
    expect(host.textContent).toContain('Иван Пример');
    await search('#22');
    expect(host.textContent).toContain('№22');
    expect(host.querySelectorAll('li')).toHaveLength(1);
    await search('ПРОВЕР');
    expect(host.querySelectorAll('li')).toHaveLength(2);
    await pickType('Сделка');
    expect(host.querySelectorAll('li')).toHaveLength(1);
    expect(host.textContent).toContain('№23');
  });
  it('сбрасывает выбор при фильтрации и отменяет восстановление по запросу', async () => {
    await mount();
    checkbox(21).click();
    await search('провер');
    checkbox(22).click();
    await nextTick();
    mocks.confirmAction.mockResolvedValueOnce(false);
    button('Восстановить выбранные').click();
    await flush();
    expect(mocks.restoreRecord).not.toHaveBeenCalled();
    button('Восстановить выбранные').click();
    await flush();
    expect(mocks.restoreRecord.mock.calls).toEqual([[22]]);
  });
  it('после восстановления не пропускает строку на границе страниц', async () => {
    mocks.trash.mockResolvedValueOnce(Array.from({ length: 200 }, (_, i) => ({ ...rows[0], id: i + 1, trashCursorAt: '2026-03-20T14:01:00.001567Z' })))
      .mockResolvedValueOnce([{ ...rows[0], id: 201 }]);
    await mount();
    checkbox(1).click();
    await nextTick();
    button('Восстановить выбранные').click();
    await flush();
    button('Загрузить ещё').click();
    await flush();
    expect(mocks.trash.mock.calls).toEqual([[200, undefined], [200, { at: '2026-03-20T14:01:00.001567Z', id: 200 }]]);
    expect(checkbox(201)).not.toBeNull();
    expect(checkbox(1)).toBeNull();
  });

  it.each(['смена сессии', '401', 'уход со страницы'])('останавливает очередь — %s', async reason => {
    await mount();
    mocks.restoreRecord.mockImplementationOnce(async () => {
      if (reason === '401') throw Object.assign(new Error(), { status: 401 });
      if (reason === 'смена сессии') token.value = 'next-session';
      else app.unmount();
    });
    checkbox(21).click();
    await nextTick();
    checkbox(22).click();
    await nextTick();
    button('Восстановить выбранные').click();
    await flush();
    expect(mocks.restoreRecord.mock.calls).toEqual([[21]]);
  });

  it('после частичного успеха сохраняет в выборе только не восстановленные записи', async () => {
    await mount();
    mocks.restoreRecord.mockRejectedValueOnce(new Error('Нет прав'));
    checkbox(21).click();
    await nextTick();
    checkbox(22).click();
    await nextTick();
    button('Восстановить выбранные').click();
    await flush();
    expect(mocks.restoreRecord.mock.calls).toEqual([[21], [22]]);
    expect(isChecked(checkbox(21))).toBe(true);
    expect(checkbox(22)).toBeNull();
    expect(isChecked(checkbox(23))).toBe(false);
    expect(mocks.error).toHaveBeenCalled();
  });
});
