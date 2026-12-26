// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import McpAdminPanel from './McpAdminPanel.vue';

const { request, confirm } = vi.hoisted(() => ({ request: vi.fn(), confirm: vi.fn() }));
vi.mock('../http', () => ({ req: request }));
vi.mock('@/lib/action-help', () => ({ confirmAction: confirm }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('./McpAccessConstructor.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./McpActionHistory.vue', () => ({ default: { props: { admin: Boolean, apiKeyId: Number }, template: '<div>Журнал {{admin}} {{apiKeyId}}</div>' } }));

const endpoint = '/api/mcp/admin';
const policy = { version: 3, mode: 'selected', userIds: [1], teamIds: [], deniedUserIds: [],
  blockedCategories: [], allowedTools: ['my_tasks', 'get_record', 'mail_list_messages'] };
const tools = [
  { name: 'my_tasks', description: 'Мои задачи', group: 'records', categories: ['records'], readOnly: true },
  { name: 'get_record', description: 'Общая карточка', group: 'records', categories: ['records', 'commercial'], readOnly: true },
  { name: 'mail_list_messages', description: 'Письма', group: 'mail', categories: ['mail'], readOnly: true, byDefault: false },
];
const key = { userId: 1, id: 8, name: 'Мой клиент', canRevoke: true, lastUsedAt: null, roleLimit: 'member',
  createdAt: '2025-01-02T03:04:05Z', expiresAt: '2025-03-04T05:06:07Z', allowedTools: ['my_tasks'] };
const snapshot = {
  policy, tools, teams: [{ id: 5, name: 'Продажи' }],
  users: [
    { id: 1, name: 'Светлана', role: 'member', isStaff: true, active: true },
    { id: 2, name: 'Николай', role: 'member', isStaff: true, active: true },
    { id: 5, name: 'Деактивирован', role: 'member', isStaff: true, active: false },
    { id: 3, name: 'Гость', role: 'member', isStaff: false },
    { id: 4, name: 'Руководитель', role: 'owner', isStaff: true },
  ],
  keys: [key, { ...key, userId: 4, id: 9, name: 'Ключ владельца', canRevoke: false }],
};
let app: App;
let host: HTMLDivElement;
async function flush() {
  await nextTick();
  await new Promise(resolve => setTimeout(resolve, 0));
  await nextTick();
}
async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(McpAdminPanel);
  app.mount(host);
  await flush();
}
function button(label: string) {
  const match = [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === label);
  if (!match) throw new Error('Нет кнопки ' + label);
  return match;
}
async function toggle(label: string) {
  const item = host.querySelector<HTMLElement>('[role="checkbox"][aria-label="' + label + '"]');
  if (!item) throw new Error('Нет флажка ' + label);
  item.click();
  await flush();
}
async function tab(name: string) {
  button(name).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  await flush();
}
function submitted() {
  const put = request.mock.calls.find(([, opt]) => opt?.method === 'PUT');
  return put ? JSON.parse(put[1].body) : undefined;
}
beforeEach(() => {
  confirm.mockReset().mockResolvedValue(true);
  request.mockReset().mockImplementation(async (url: string, opt?: RequestInit) => {
    if (url === endpoint && !opt?.method) return structuredClone(snapshot);
    if (url === endpoint + '/policy' && opt?.method === 'PUT') return { ...JSON.parse(String(opt.body)), version: 4 };
    if (url === endpoint + '/keys/8' && opt?.method === 'DELETE') return { ok: true };
    throw new Error('Неожиданный запрос ' + url);
  });
});
afterEach(() => { app?.unmount(); document.body.replaceChildren(); });

describe('Настройки MCP организации', () => {
  it('показывает только сотрудников и сохраняет отдел и персональные исключения с версией', async () => {
    await mount();
    expect(host.textContent).not.toContain('Гость');
    expect(host.textContent).not.toContain('Руководитель');
    expect(host.textContent).not.toContain('Деактивирован');
    await toggle('Отделы · Продажи');
    await toggle('Исключения · Светлана');
    await toggle('Сотрудники · Николай');
    button('Сохранить доступ').click();
    await flush();
    expect(submitted()).toEqual({ ...policy, userIds: [2], teamIds: [5], deniedUserIds: [1] });
    expect(button('Сохранить доступ').disabled).toBe(true);
    button('Все сотрудники').click();
    await flush();
    button('Сохранить доступ').click();
    await flush();
    expect(JSON.parse(request.mock.calls.at(-1)![1].body)).toMatchObject({ version: 4, mode: 'all', deniedUserIds: [1] });
  });
  it('учитывает ограничения источников и сохраняет исходный список инструментов при запрете категории', async () => {
    await mount();
    await toggle('Сделки, договоры и финансовые записи');
    expect(host.textContent).toContain('Доступно 2 из 3');
    expect(host.querySelector('[aria-label="get_record"]')).toBeNull();
    button('Сохранить доступ').click();
    await flush();
    expect(submitted()).toEqual({ ...policy, blockedCategories: ['commercial'] });
    await toggle('Сделки, договоры и финансовые записи');
    expect(host.querySelector('[aria-label="get_record"]')?.getAttribute('aria-checked')).toBe('true');
  });
  it('выбор только чтения исключает почту и заблокированные источники', async () => {
    await mount();
    expect(host.textContent).toContain('доступ к своей почте');
    await toggle('Сделки, договоры и финансовые записи');
    button('Только чтение').click();
    await flush();
    expect(host.textContent).not.toContain('доступ к своей почте');
    button('Сохранить доступ').click();
    await flush();
    expect(submitted().allowedTools).toEqual(['my_tasks']);
  });
  it('предупреждает о праве на изменение и сохраняет выбранные отделы при смене режима', async () => {
    request.mockResolvedValueOnce({
      ...snapshot,
      policy: { ...policy, allowedTools: ['create_record'] },
      tools: [...tools, { name: 'create_record', categories: ['records'], readOnly: false, description: 'Создать' }],
    });
    await mount();
    expect(host.textContent).toContain('которые изменяют данные');
    await toggle('Отделы · Продажи');
    button('Запретить').click();
    await flush();
    expect(host.textContent).toContain('сотрудники и отделы сохранятся');
    button('Выбрать сотрудников и отделы').click();
    await flush();
    expect(host.querySelector('[aria-label="Отделы · Продажи"]')?.getAttribute('aria-checked')).toBe('true');
  });
  it('подтверждает полную блокировку по источникам даже при непустом списке допущенных инструментов', async () => {
    await mount();
    await toggle('Почтовые ящики и письма');
    await toggle('Все карточки и задачи');
    expect(host.textContent).toContain('Доступно 0 из 3');
    confirm.mockResolvedValueOnce(false);
    button('Сохранить доступ').click();
    await flush();
    expect(confirm).toHaveBeenCalledOnce();
    expect(submitted()).toBeUndefined();
  });
  it('предупреждает, если заблокированы все инструменты, отмена сохраняет черновик', async () => {
    await mount();
    button('Снять все').click();
    await flush();
    expect(host.textContent).toContain('Доступно 0 из 3');
    confirm.mockResolvedValueOnce(false);
    button('Сохранить доступ').click();
    await flush();
    expect(submitted()).toBeUndefined();
    button('Сохранить доступ').click();
    await flush();
    expect(submitted().allowedTools).toEqual([]);
  });
  it('не перезаписывает изменения другого администратора при конфликте версий', async () => {
    await mount();
    button('Запретить').click();
    await flush();
    request.mockRejectedValueOnce(Object.assign(new Error('Конфликт версий'), { status: 409 }));
    button('Сохранить доступ').click();
    await flush();
    expect(host.textContent).toContain('Другой администратор');
    expect(button('Сохранить доступ').disabled).toBe(true);
    button('Загрузить актуальные настройки').click();
    await flush();
    expect(button('Сохранить доступ').disabled).toBe(true);
    expect(host.textContent).not.toContain('Другой администратор');
  });
  it('разрешает отзыв только доступного ключа и учитывает отмену', async () => {
    await mount();
    await tab('Ключи');
    expect(host.textContent).toContain('Ключ владельца');
    expect(host.textContent).toContain('Светлана');
    expect(host.textContent).toContain('Истёк');
    expect([...host.querySelectorAll('button')].filter(el => el.textContent?.trim() === 'Отозвать')).toHaveLength(1);
    confirm.mockResolvedValueOnce(false);
    button('Отозвать').click();
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    button('Отозвать').click();
    await flush();
    expect(request).toHaveBeenCalledWith(endpoint + '/keys/8', { method: 'DELETE' });
    expect(host.textContent).not.toContain('Мой клиент');
    expect(host.textContent).toContain('Ключ владельца');
  });
  it('показывает журнал по ключу и снимает фильтр', async () => {
    await mount();
    await tab('Ключи');
    host.querySelector<HTMLElement>('[aria-label="История ключа Мой клиент"]')!.click();
    await flush();
    expect(host.textContent).toContain('Журнал true 8');
    button('Все действия').click();
    await flush();
    expect(host.textContent).not.toContain('Журнал true 8');
  });
  it('разрешает повторить загрузку при ошибке и не показывает пустую форму для сохранения', async () => {
    request.mockRejectedValueOnce(new Error('Нет соединения'));
    await mount();
    expect(host.textContent).toContain('Нет соединения');
    expect(host.textContent).not.toContain('Сохранить доступ');
    button('Повторить').click();
    await flush();
    expect(host.textContent).toContain('Сохранить доступ');
  });
});
