// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import TaskScopePicker from './TaskScopePicker.vue';
import { resetTaskViewScope, setTaskViewScope, taskScopeParams } from './task-view-scope';
const { users, viewer } = await vi.hoisted(async () => {
  const { ref } = await import('vue');
  return { users: vi.fn(), viewer: ref<{ id: number; role: string } | null>({ id: 1, role: 'owner' }) };
});
vi.mock('../api', () => ({ api: { users } }));
vi.mock('../auth', () => ({ currentUser: viewer }));
let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async (): Promise<void> => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }
};
const press = (el: Element, key: string): boolean =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
const labelOf = (el: Element): string => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

async function mount(): Promise<void> {
  host = document.createElement('div'); document.body.append(host);
  app = createApp(TaskScopePicker); app.mount(host); await flush();
}
async function openByAria(label: string): Promise<HTMLElement[]> {
  const trigger = host!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  trigger.focus();
  press(trigger, 'Enter');
  await flush();
  return [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
}
async function choose(label: string, optionText: string): Promise<void> {
  const items = await openByAria(label);
  const item = items.find((el) => labelOf(el) === optionText);
  if (!item) throw new Error(`Нет пункта «${optionText}» среди: ${items.map(labelOf).join(', ')}`);
  item.focus();
  press(item, 'Enter');
  await flush();
}
beforeEach(() => {
  resetTaskViewScope(); vi.clearAllMocks(); viewer.value = { id: 1, role: 'owner' };
  users.mockResolvedValue([{ id: 42, name: 'Анна', login: 'anna', kind: 'staff', status: 'active' }]);
});
afterEach(() => { app?.unmount(); host?.remove(); document.body.innerHTML = ''; app = undefined; host = undefined; });
describe('выбор исполнителя задач', () => {
  it('начинает с личного режима и меняет его только после явного выбора', async () => {
    await mount(); expect(users).not.toHaveBeenCalled();
    expect(taskScopeParams()).toEqual({ taskScope: 'mine' });
    await choose('Показывать задачи', 'Все задачи');
    expect(taskScopeParams()).toEqual({ taskScope: 'all' });
    await choose('Показывать задачи', 'Задачи сотрудника');
    expect(taskScopeParams()).toEqual({ taskScope: 'all' });
    await choose('Исполнитель задач', 'Анна');
    expect(taskScopeParams()).toEqual({ taskScope: 'user', taskUserId: 42 });
  });
  it('загружает выбранного сотрудника после возвращения в раздел', async () => {
    setTaskViewScope({ mode: 'user', userId: 42 }); await mount();
    expect(users).toHaveBeenCalledTimes(1);
    expect(labelOf(host!.querySelector('button[aria-label="Исполнитель задач"]')!)).toBe('Анна');
  });
  it('предлагает повторить загрузку после ошибки без изменения области задач', async () => {
    users.mockRejectedValueOnce(new Error('Нет связи')); await mount();
    await choose('Показывать задачи', 'Задачи сотрудника');
    expect(host!.querySelector('[role="alert"]')!.textContent).toContain('Нет связи');
    expect(taskScopeParams()).toEqual({ taskScope: 'mine' });
    host!.querySelector<HTMLButtonElement>('[role="alert"] button')!.click(); await flush();
    expect(host!.querySelector('[role="alert"]')).toBeNull();
    await choose('Исполнитель задач', 'Анна');
    expect(taskScopeParams()).toEqual({ taskScope: 'user', taskUserId: 42 });
  });
  it('участнику — «Мои / Все задачи», но не задачи конкретного сотрудника (жучки №76, №78)', async () => {
    viewer.value = { id: 2, role: 'member' }; await mount();
    const options = (await openByAria('Показывать задачи')).map(labelOf);
    expect(options).toEqual(['Мои задачи', 'Я постановщик', 'Наблюдаю', 'Все задачи']);
    expect(users).not.toHaveBeenCalled();
  });
  it('постановщик и наблюдатель выбираются без загрузки чужих сотрудников', async () => {
    viewer.value = { id: 2, role: 'member' }; await mount();
    await choose('Показывать задачи', 'Я постановщик');
    expect(taskScopeParams()).toEqual({ taskScope: 'created' });
    await choose('Показывать задачи', 'Наблюдаю');
    expect(taskScopeParams()).toEqual({ taskScope: 'watching' });
    expect(users).not.toHaveBeenCalled();
  });
});
