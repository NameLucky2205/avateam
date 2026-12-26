// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import type { TaskListScope } from '../api';
import DevMyTasks from './DevMyTasks.vue';

const mocks = vi.hoisted(() => ({
  taskList: vi.fn(), openRecord: vi.fn(), completed: vi.fn(), recordLinks: vi.fn(), setStatus: vi.fn(), confirmAction: vi.fn(), error: vi.fn(),
}));
vi.mock('../api', () => ({ api: {
  boards: { taskList: mocks.taskList }, recordLinks: mocks.recordLinks, setStatus: mocks.setStatus,
} }));
vi.mock('../auth', () => ({ currentUser: { get value() { return { id: 1, isStaff: true }; } } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: mocks.error } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));

let app: App;
/** Отбор выбирает DevMyWork (его тест рядом); здесь он приходит свойством. */
const view = reactive<{ scope: TaskListScope; userId: number | null; exclude: number[]; quietEmpty: boolean }>(
  { scope: 'mine', userId: null, exclude: [], quietEmpty: false });
async function pick(scope: TaskListScope) { view.scope = scope; await flush(); }
const host = document.createElement('div');
const details = {
  path: { steps: ['К работе', 'В работе', 'На проверке', 'Готово'], current: 1 }, since: null, returned: false, release: null,
  blockedBy: [], assignees: [{ id: 3, name: 'Анна' }], onProdSince: null, estimate: 3, estimateScale: 'number',
};
const task = { id: 21, seq: 38, title: 'Отчёт', boardId: 5, boardName: 'Релиз', columnName: 'В работе', statusActive: true, ...details };
const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
const finishButton = () => host.querySelector<HTMLButtonElement>('article button')!;
async function flush() {
  await new Promise(resolve => setTimeout(resolve, 0));
  await nextTick();
}

beforeEach(async () => {
  vi.resetAllMocks();
  Object.assign(view, { scope: 'mine', userId: null, exclude: [], quietEmpty: false });
  mocks.taskList.mockResolvedValue({ items: [task, { ...task, id: 22, statusActive: false }], total: 2, limit: 100 });
  mocks.recordLinks.mockResolvedValue([{ kind: 'depends', dir: 'out', otherId: 8, otherTitle: 'Сборка', otherOpen: true }]);
  mocks.setStatus.mockResolvedValue({ id: 21 });
  document.body.appendChild(host);
  app = createApp({ render: () => h(DevMyTasks, { ...view, title: 'Мои задачи', onOpenRecord: mocks.openRecord, onCompleted: mocks.completed }) });
  app.mount(host);
  await flush();
});
afterEach(() => { app.unmount(); host.remove(); });

describe('список всех досок (#151)', () => {
  it('показывает приоритет у номера, а просрочку — только у даты открытой задачи', async () => {
    const past = '2020-01-01T12:00:00Z';
    mocks.taskList.mockResolvedValueOnce({
      items: [
        { ...task, priority: 1, dueAt: '2099-01-01T12:00:00Z' },
        { ...task, id: 22, priority: 2, dueAt: past },
        { ...task, id: 23, priority: null, dueAt: past, statusActive: false },
      ],
      total: 3, limit: 100,
    });
    button('Обновить').click();
    await flush();

    const rows = [...host.querySelectorAll('article')];
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.style.backgroundColor).toBe('');
      expect(row.style.borderColor).toBe('');
      expect(row.style.boxShadow).toBe('');
    }
    expect(rows[0]!.querySelector('[title="Высокий приоритет"]')).toBeTruthy();
    expect(rows[1]!.querySelector('[title="Средний приоритет"]')).toBeTruthy();
    expect(rows[2]!.querySelector('[title$="приоритет"]')).toBeNull();
    expect(rows.map(row => !!row.querySelector('.text-destructive'))).toEqual([false, true, false]);
  });

  it('колонка расходится со статусом — её нет в строке, она в подсказке шага; остальное на месте (#402)', async () => {
    const working = { ...task, statusKey: 'in_progress', statusName: 'В работе' };
    const items = [
      { ...working, id: 31, columnName: 'Бэклог', columnStage: 'backlog' },
      { ...working, id: 32, columnName: 'В деле', columnStage: 'active' },
      { ...working, id: 33, columnName: 'Своя', columnStage: null },
    ];
    mocks.taskList.mockResolvedValue({ items, total: 3, limit: 100 });
    button('Обновить').click();
    await flush();
    const rows = [...host.querySelectorAll('article')];
    expect(rows[0]!.textContent).not.toContain('Бэклог');
    expect(rows[0]!.querySelector<HTMLElement>('[data-test="work-step"]')!.title)
      .toContain('Карточка стоит в колонке «Бэклог», статус задачи — «В работе»');
    expect(rows[1]!.textContent).toContain('В деле');
    expect(rows[2]!.textContent).toContain('Своя');
    expect(rows[1]!.querySelector<HTMLElement>('[data-test="work-step"]')!.title).not.toContain('Карточка стоит');
    // В чужом списке исполнитель остаётся, даже когда колонки нет.
    await pick('all');
    expect(host.querySelector('article')!.textContent).toContain('· Анна');
  });

  it('показывает шаг пути, релиз, срок и оценку, а возврат и блокер называет словами (#388)', async () => {
    mocks.taskList.mockResolvedValueOnce({ items: [{
      ...task, returned: true, dueAt: '2099-01-05T12:00:00Z', release: { id: 9, title: 'Релиз 3.5', dueAt: null },
      blockedBy: [{ id: 8, key: 'AVA-8', title: 'Сборка' }],
    }], total: 1, limit: 100 });
    button('Обновить').click(); await flush();
    const text = host.querySelector('article')!.textContent!;
    for (const part of ['в работе', 'Релиз 3.5', 'до 05.01.99', '3 оч.', 'вернули с проверки', 'ждёт AVA-8']) expect(text).toContain(part);
    expect(host.querySelectorAll('[data-test="work-path"] [title]').length).toBeGreaterThan(3);
  });

  it('показанное блоками и сотрудника передаёт серверу, в чужом списке называет исполнителя (#388)', async () => {
    view.exclude = [21, 22]; await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('mine', false, 0, { exclude: [21, 22] });
    expect(host.querySelector('article')!.textContent).not.toContain('Анна');
    Object.assign(view, { scope: 'user', userId: 7, exclude: [] }); await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('user', false, 0, { userId: 7 });
    expect(host.querySelector('article')!.textContent).toContain('Анна');
  });

  it('под блоками пустой список не занимает места, но выполненные из него достать можно (#388)', async () => {
    mocks.taskList.mockResolvedValue({ items: [], total: 0, limit: 100 });
    view.quietEmpty = true;
    button('Обновить').click(); await flush();
    expect(host.textContent).not.toContain('Мои задачи');
    expect(host.textContent).not.toContain('ничего не назначено');
    button('Только незакрытые').click(); await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('mine', true, 0, {});
    expect(host.textContent).toContain('На вас ничего не назначено');
  });

  it('показывает личные задачи по умолчанию, в общем списке только открывает карточки', async () => {
    expect(mocks.taskList).toHaveBeenCalledWith('mine', false, 0, {});
    mocks.taskList.mockResolvedValue({ items: [{ ...task, id: 32, title: 'План команды' }], total: 1, limit: 100 });
    await pick('all');
    expect(mocks.taskList).toHaveBeenCalledWith('all', false, 0, {});
    expect(host.textContent).toContain('План команды');
    expect(finishButton()).toBeNull();
    host.querySelector('article')!.click();
    expect(mocks.openRecord).toHaveBeenCalledWith(32);
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(mocks.recordLinks).not.toHaveBeenCalled();
  });

  it('переходит за 300-ю задачу, сбрасывает страницу при смене фильтра и режима', async () => {
    mocks.taskList.mockImplementation(async (_scope: string, _done: boolean, start: number) => ({
      items: [{ ...task, id: start + 1, title: `Задача ${start + 1}` }], total: 301, limit: 100,
    }));
    await pick('all');
    for (const offset of [100, 200, 300]) {
      button('Далее').click(); await flush();
      expect(mocks.taskList).toHaveBeenLastCalledWith('all', false, offset, {});
    }
    expect(host.textContent).toContain('Задача 301');
    expect(button('Далее').disabled).toBe(true);
    button('Назад').click(); await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('all', false, 200, {});
    button('Только незакрытые').click(); await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('all', true, 0, {});
    button('Далее').click(); await flush();
    await pick('mine');
    expect(mocks.taskList).toHaveBeenLastCalledWith('mine', true, 0, {});
  });

  it('после закрытия 301-й задачи открывает страницу 201–300 в личном списке', async () => {
    mocks.recordLinks.mockResolvedValue([]);
    mocks.taskList.mockImplementation(async (_scope: string, _done: boolean, start: number) => {
      const total = mocks.setStatus.mock.calls.length ? 300 : 301;
      const items = Array.from({ length: Math.min(100, total - start) }, (_, index) =>
        ({ ...task, id: start + index + 1, title: `Задача ${start + index + 1}` }));
      return { total, items, limit: 100 };
    });
    button('Обновить').click(); await flush();
    for (let i = 0; i < 3; i++) { button('Далее').click(); await flush(); }
    expect(host.textContent).toContain('Задача 301');
    finishButton().click(); await flush();
    expect(mocks.setStatus).toHaveBeenCalledWith(301, 'done', undefined, {});
    expect(mocks.taskList.mock.calls.slice(-2)).toEqual([['mine', false, 300, {}], ['mine', false, 200, {}]]);
    expect(host.textContent).toContain('201–300 из 300');
    expect(button('Далее').disabled).toBe(true);
  });

  it('если список опустел полностью, не повторяет запрос и сбрасывает смещение', async () => {
    mocks.taskList.mockResolvedValueOnce({ items: [task], total: 101, limit: 100 })
      .mockResolvedValueOnce({ items: [], total: 0, limit: 100 });
    await pick('all');
    button('Далее').click(); await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('all', false, 100, {});
    expect(host.textContent).toContain('На доступных досках нет');
    button('Обновить').click(); await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('all', false, 0, {});
  });

  it('делает не более одного повтора при повторном сокращении списка', async () => {
    mocks.taskList.mockResolvedValueOnce({ items: [task], total: 201, limit: 100 })
      .mockResolvedValueOnce({ items: [task], total: 201, limit: 100 })
      .mockResolvedValueOnce({ items: [], total: 150, limit: 100 })
      .mockResolvedValueOnce({ items: [], total: 75, limit: 100 });
    await pick('all');
    button('Далее').click(); await flush();
    button('Далее').click(); await flush();
    expect(mocks.taskList.mock.calls.slice(1).map(call => call[2])).toEqual([0, 100, 200, 100]);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Обновить');
    button('Обновить').click(); await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('all', false, 0, {});
  });

  it('не показывает поздний ответ общего списка после возврата в личный', async () => {
    let release!: (result: unknown) => void;
    mocks.taskList.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    await pick('all');
    await pick('mine');
    release({ items: [{ ...task, title: 'Общая задача' }], total: 1, limit: 100 });
    await flush();
    expect(host.textContent).not.toContain('Общая задача');
    expect(host.textContent).toContain('Отчёт');
  });

  it('не оставляет задачи предыдущего режима при сбое загрузки', async () => {
    mocks.taskList.mockRejectedValueOnce(new Error('Доступ закрыт'));
    await pick('all');
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Доступ закрыт');
    expect(host.querySelector('article')).toBeNull();
    button('Обновить').click(); await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('all', false, 0, {});
  });
});

describe('Мои задачи (#335, #338)', () => {
  it('оставляет прежний номер и спрашивает о блокере отдельно от подзадач', async () => {
    expect(host.textContent).toContain('AVA-21 · #38');
    for (const action of ['cancel', 'confirm']) {
      const finish = finishButton();
      finish.focus();
      finish.click();
      await flush();
      expect(mocks.recordLinks).toHaveBeenCalledWith(21);
      expect(document.querySelector('[data-test="blocked-drop-dialog"]')?.textContent).toContain('Ждёт AVA-8');
      expect(mocks.setStatus).not.toHaveBeenCalled();
      if (action === 'confirm') {
        mocks.setStatus.mockRejectedValueOnce(Object.assign(new Error('Подзадачи'), { code: 'open_children' }));
        mocks.confirmAction.mockResolvedValueOnce(true);
      }
      document.querySelector<HTMLButtonElement>(`[data-test="blocked-drop-${action}"]`)!.click();
      await flush();
      if (action === 'cancel') expect(document.activeElement).toBe(finish);
    }
    expect(mocks.setStatus).toHaveBeenCalledTimes(2);
    expect(mocks.setStatus).toHaveBeenLastCalledWith(21, 'done', undefined, { closeChildren: true });
    expect(mocks.recordLinks).toHaveBeenCalledTimes(2);
    expect(mocks.completed).toHaveBeenCalledTimes(1);
  });

  it('после обновления списка запоздалое подтверждение не завершает задачу', async () => {
    let release!: (links: unknown[]) => void;
    mocks.recordLinks.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    finishButton().click();
    button('Обновить').click();
    await flush();
    release([]);
    await flush();
    expect(mocks.setStatus).not.toHaveBeenCalled();
  });

  it('не меняет закрытую задачу и не продолжает после ошибки связей', async () => {
    host.querySelectorAll<HTMLButtonElement>('article button')[1]!.click();
    expect(mocks.recordLinks).not.toHaveBeenCalled();
    mocks.recordLinks.mockRejectedValueOnce(new Error('Связи недоступны'));
    finishButton().click();
    await flush();
    expect(mocks.error).toHaveBeenCalledWith('Связи недоступны');
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(finishButton().disabled).toBe(false);
  });
});
