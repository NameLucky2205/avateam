// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
vi.mock('../http', () => ({ req: vi.fn() }));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref(null) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/ui/dialog', async () => {
  const { defineComponent, h } = await import('vue');
  const slot = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) });
  return { Dialog: slot, DialogContent: slot, DialogHeader: slot, DialogTitle: slot, DialogDescription: slot, DialogFooter: slot };
});
vi.mock('../profile/AvatarEditor.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ props: ['userId', 'name', 'disabled'], emits: ['pending'], setup: (props, { emit }) => () => h('div', {
    'data-avatar-user': props.userId, 'data-disabled': String(props.disabled),
  }, [h('button', { type: 'button', 'data-select-photo': '', onClick: () => emit('pending', true) }, 'Выбрать фото')]) }) };
});
import { req } from '../http';
import { currentUser } from '../auth';
import type { AdminUser } from './admin-types';
import type { NamedPermissionRole, PermissionRoleUser } from '@/constructors/permission-roles-api';
import UserForm from './UserForm.vue';

const BUILTIN_ROLES: NamedPermissionRole[] = [
  { id: 10, key: 'dev-role', name: 'Разработчик', kind: 'custom', active: true, rules: [] },
  { id: 11, key: 'support-l1', name: 'Техподдержка · 1-я линия', kind: 'custom', active: true, rules: [] },
  { id: 12, key: 'support-l2', name: 'Техподдержка · 2-я линия', kind: 'custom', active: true, rules: [] },
  { id: 13, key: 'sales-role', name: 'Менеджер продаж', kind: 'custom', active: true, rules: [] },
  { id: 14, key: 'ai-agent', name: 'ИИ-агент', kind: 'agent', active: true, rules: [] },
  { id: 15, key: 'inactive-role', name: 'Выключенная роль', kind: 'custom', active: false, rules: [] },
];

const user = (id: number, patch: Partial<AdminUser> = {}): AdminUser => ({
  id, login: `staff${id}`, name: 'Анна', surname: 'Петрова', email: 'anna@example.com', role: 'member', kind: 'staff',
  isStaff: true, status: 'active', mailbox: null, description: '', sections: null,
  agent: { ownerId: null, ownerName: null, host: '', model: '' }, ...patch,
});
let users: AdminUser[];
let roles: NamedPermissionRole[];
let roleUsers: PermissionRoleUser[];
let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await new Promise((done) => setTimeout(done, 0)); await nextTick(); };
function mount(initial: number | null = 2) {
  const id = ref<number | null>(initial);
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ setup: () => () => h(UserForm, { userId: id.value }) }); app.mount(host);
  return id;
}
function button(label: string) { return Array.from(host?.querySelectorAll('button') ?? []).find((b) => b.textContent?.trim() === label)!; }
async function input(id: string, value: string) {
  const element = host!.querySelector<HTMLInputElement>(`#${id}`)!;
  element.value = value; element.dispatchEvent(new Event('input', { bubbles: true })); await nextTick();
}
async function chooseRoleOption(label: string) {
  const trigger = host!.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Роль прав доступа"]')!;
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await flush();
  const option = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'))
    .find((el) => el.textContent?.trim() === label);
  if (!option) throw new Error(`Option not found: ${label}`);
  option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
  option.click();
  await flush();
}
beforeEach(() => {
  users = [user(2)];
  roles = [...BUILTIN_ROLES];
  roleUsers = [{ id: 2, name: 'Анна Петрова', login: 'staff2', role: 'member', kind: 'staff', permissionRoleId: null }];
  vi.clearAllMocks();
  currentUser.value = { id: 1, role: 'owner', login: 'owner', name: 'Владелец' };
  vi.mocked(req).mockImplementation(async (url, init) => {
    if (url === '/api/admin/users' && !init?.method) return users;
    if (url === '/api/admin/users' && init?.method === 'POST') return user(99, { login: 'new.person' });
    if (url === '/api/permission-roles') return roles;
    if (url === '/api/permission-role-users') return roleUsers;
    if (url.startsWith('/api/permission-role-users/') && init?.method === 'PUT') return { ok: true };
    if (url === '/api/teams' || url.endsWith('/keys')) return [];
    if (url.endsWith('/mailbox')) return { email: 'anna@avateam.ru' };
    return users[0];
  });
});
afterEach(() => { app?.unmount(); app = undefined; host?.remove(); host = undefined; });

describe('карточка пользователя с фото и группами полей', () => {
  it('пока пользователь загружается, не предлагает менять пустую карточку или фото', async () => {
    vi.mocked(req).mockImplementation(async (url) => url === '/api/admin/users' ? new Promise(() => {}) : []);
    mount(); await nextTick();
    expect(host?.textContent).toContain('Загружаем пользователя');
    expect(host?.querySelector('#uf-name')).toBeNull();
    expect(host?.querySelector('[data-avatar-user]')).toBeNull();
    expect(button('Сохранить').disabled).toBe(true);
  });

  it('ошибка загрузки блокирует редактирование и позволяет повторить запрос', async () => {
    vi.mocked(req).mockImplementation(async (url) => {
      if (url === '/api/admin/users') throw new Error('Нет связи'); return [];
    });
    mount(); await flush();
    expect(host?.textContent).toContain('Нет связи');
    expect(host?.querySelector('#uf-name')).toBeNull();
    expect(button('Сохранить').disabled).toBe(true);
    vi.mocked(req).mockResolvedValue(users);
    button('Повторить загрузку').click(); await flush();
    expect(host?.querySelector('[data-avatar-user]')?.getAttribute('data-avatar-user')).toBe('2');
    expect(host?.querySelector<HTMLInputElement>('#uf-name')?.value).toBe('Анна');
  });

  it('сохраняет прежние поля и создаёт отсутствующий ящик при редактировании', async () => {
    mount(); await flush();
    expect(Array.from(host?.querySelectorAll('h3') ?? []).map((h) => h.textContent)).toEqual(['Профиль', 'Контакты', 'Доступ и безопасность']);
    expect(host?.querySelector<HTMLInputElement>('#uf-login')?.disabled).toBe(true);
    await input('uf-name', 'Мария');
    host?.querySelector<HTMLButtonElement>('[role="checkbox"]')?.click(); await nextTick();
    await input('uf-mailbox', 'anna@avateam.ru');
    button('Сохранить').click(); await flush();
    const patch = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/admin/users/2' && init?.method === 'PATCH');
    expect(JSON.parse(patch?.[1]?.body as string)).toMatchObject({ name: 'Мария', surname: 'Петрова', email: 'anna@example.com', role: 'member', kind: 'staff', sections: null });
    expect(req).toHaveBeenCalledWith('/api/admin/users/2/mailbox', { method: 'POST', body: JSON.stringify({ address: 'anna@avateam.ru' }) });
  });

  it('переименование существующего ящика сохраняет отдельный запрос PATCH', async () => {
    users = [user(2, { mailbox: 'old@avateam.ru' })]; mount(); await flush();
    await input('uf-mailbox-edit', 'new@avateam.ru'); button('Сохранить').click(); await flush();
    expect(req).toHaveBeenCalledWith('/api/admin/users/2/mailbox', { method: 'PATCH', body: JSON.stringify({ address: 'new@avateam.ru' }) });
  });

  it('показывает и сохраняет рабочие контакты, должность и отдел', async () => {
    users = [user(2, { phone: '+7 999 111-22-33', jobTitle: 'Инженер', department: 'Поддержка' })];
    mount(); await flush();
    expect(host?.querySelector<HTMLInputElement>('#uf-phone')?.value).toBe('+7 999 111-22-33');
    expect(host?.querySelector<HTMLInputElement>('#uf-job-title')?.value).toBe('Инженер');
    expect(host?.querySelector<HTMLInputElement>('#uf-department')?.value).toBe('Поддержка');
    await input('uf-phone', '+7 999 222-33-44');
    await input('uf-job-title', 'Руководитель');
    await input('uf-department', 'Разработка');
    button('Сохранить').click(); await flush();
    const patch = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/admin/users/2' && init?.method === 'PATCH');
    expect(JSON.parse(patch?.[1]?.body as string)).toMatchObject({ phone: '+7 999 222-33-44', jobTitle: 'Руководитель', department: 'Разработка' });
  });

  it('не закрывает карточку общим сохранением, пока новое фото ожидает отдельного подтверждения', async () => {
    mount(); await flush();
    host?.querySelector<HTMLButtonElement>('[data-select-photo]')?.click(); await nextTick();
    expect(button('Сохранить').disabled).toBe(true);
    expect(host?.textContent).toContain('Сначала сохраните фото или отмените его выбор');
    button('Сохранить').click(); await flush();
    expect(vi.mocked(req).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });

  it('администратор видит запрет изменения владельца, но может менять другого администратора', async () => {
    currentUser.value = { id: 1, role: 'admin', login: 'admin', name: 'Администратор' };
    users = [user(2, { role: 'owner' }), user(3, { role: 'admin' })];
    const id = mount(); await flush();
    expect(host?.textContent).toContain('Карточку владельца может изменять только владелец');
    expect(host?.querySelector('fieldset')?.disabled).toBe(true);
    expect(host?.querySelector('[data-avatar-user]')?.getAttribute('data-disabled')).toBe('true');
    expect(button('Сохранить').disabled).toBe(true);
    id.value = 3; await flush();
    expect(host?.querySelector('fieldset')?.disabled).toBe(false);
    expect(button('Сохранить').disabled).toBe(false);
  });

  it('владелец меняет свои данные, сохраняя неизменными роль и тип', async () => {
    users = [user(2, { role: 'owner' })]; mount(); await flush();
    expect(host?.querySelector('fieldset')?.disabled).toBe(false);
    const choices = Array.from(host?.querySelectorAll<HTMLButtonElement>('[role="combobox"]') ?? []);
    expect(choices).toHaveLength(2); expect(choices.every((choice) => choice.disabled)).toBe(true);
    expect(host?.textContent).toContain('Роль и тип владельца в этой карточке не меняются');
  });

  it('при создании сохраняет все поля и объясняет, когда можно добавить фото', async () => {
    mount(null); await flush();
    expect(host?.querySelector('[data-avatar-user]')).toBeNull();
    expect(host?.textContent).toContain('Фото можно добавить после создания пользователя');
    expect(host?.textContent).toContain('Базовый доступ (по умолчанию)');
    await input('uf-login', 'new.person'); await input('uf-name', 'Новый'); await input('uf-password', 'secure1234');
    button('Создать пользователя').click(); await flush();
    const call = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/admin/users' && init?.method === 'POST');
    expect(JSON.parse(call?.[1]?.body as string)).toMatchObject({ login: 'new.person', name: 'Новый', password: 'secure1234', createMailbox: true, mailboxAddress: 'new.person@avateam.ru' });
  });

  it('требует минимум 10 символов в пароле и блокирует сохранение короткого пароля', async () => {
    mount(null); await flush();
    const errEl = host!.querySelector<HTMLElement>('#uf-password-error')!;
    const scrollSpy = vi.fn();
    errEl.scrollIntoView = scrollSpy;
    await input('uf-login', 'new.person'); await input('uf-name', 'Новый'); await input('uf-password', 'short1234');
    await nextTick();
    expect(host?.textContent).toContain('Пароль должен содержать минимум 10 символов');
    expect(errEl.className).toContain('text-xs');
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
    expect(button('Создать пользователя').disabled).toBe(true);
    expect(host?.querySelector('input[type="checkbox"]')).toBeNull();
    expect(host?.querySelector('[role="checkbox"][aria-label="Ограничить набором разделов"]')).not.toBeNull();
    await input('uf-password', 'strong1234');
    expect(button('Создать пользователя').disabled).toBe(false);
  });

  it('отправляет sections: [] (а не null), если включено ограничение разделов и выбрано 0 разделов', async () => {
    mount(null); await flush();
    await input('uf-login', 'restricted.user');
    await input('uf-name', 'Ограниченный');
    await input('uf-password', 'secure1234');
    host!.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="Ограничить набором разделов"]')!.click();
    await nextTick();
    expect(host?.textContent).toContain('Ни один дополнительный раздел не выбран');
    button('Создать пользователя').click(); await flush();
    const call = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/admin/users' && init?.method === 'POST');
    expect(JSON.parse(call?.[1]?.body as string).sections).toEqual([]);
  });

  it('при создании с ролью «Разработчик» автоматически предлагает разделы и назначает роль через API', async () => {
    mount(null); await flush();
    await input('uf-login', 'dev.user');
    await input('uf-name', 'Иван');
    await input('uf-password', 'secure1234');
    await chooseRoleOption('Разработчик');
    expect(host?.textContent).toContain('Применены рекомендуемые разделы');
    button('Создать пользователя').click(); await flush();
    const post = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/admin/users' && init?.method === 'POST');
    expect(JSON.parse(post?.[1]?.body as string).sections).toEqual(['overview', 'dev', 'calendar', 'assistant']);
    expect(req).toHaveBeenCalledWith('/api/permission-role-users/99', {
      method: 'PUT',
      body: JSON.stringify({ roleId: 10 }),
    });
  });

  it('при редактировании показывает кнопку применения пресета разделов и сохраняет выбранную роль', async () => {
    roleUsers = [{ id: 2, name: 'Анна Петрова', login: 'staff2', role: 'member', kind: 'staff', permissionRoleId: 10 }];
    mount(2); await flush();
    // При смене роли в режиме редактирования разделы не затираются молча — показывается кнопка пресета.
    await chooseRoleOption('Техподдержка · 1-я линия');
    const applyBtn = host!.querySelector<HTMLButtonElement>('[data-apply-role-preset]');
    expect(applyBtn).not.toBeNull();
    applyBtn!.click(); await nextTick();
    button('Сохранить').click(); await flush();
    const patch = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/admin/users/2' && init?.method === 'PATCH');
    expect(JSON.parse(patch?.[1]?.body as string).sections).toEqual(['overview', 'channels', 'mail']);
    expect(req).toHaveBeenCalledWith('/api/permission-role-users/2', {
      method: 'PUT',
      body: JSON.stringify({ roleId: 11 }),
    });
  });

  it('поддерживает пресеты «Техподдержка · 2-я линия» и «Менеджер продаж»', async () => {
    mount(null); await flush();
    await input('uf-login', 'l2.user');
    await input('uf-name', 'Олег');
    await input('uf-password', 'secure1234');
    await chooseRoleOption('Техподдержка · 2-я линия');
    button('Создать пользователя').click(); await flush();
    const l2Post = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/admin/users' && init?.method === 'POST');
    expect(JSON.parse(l2Post?.[1]?.body as string).sections).toEqual(['overview', 'channels', 'dev', 'mail']);

    vi.mocked(req).mockClear();
    await chooseRoleOption('Менеджер продаж');
    button('Создать пользователя').click(); await flush();
    const salesPost = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/admin/users' && init?.method === 'POST');
    expect(JSON.parse(salesPost?.[1]?.body as string).sections).toEqual(['documents', 'overview', 'mail', 'calendar', 'reports']);
  });

  it('снимает назначенную роль прав при выборе «По умолчанию (без доп. роли)»', async () => {
    roleUsers = [{ id: 2, name: 'Анна Петрова', login: 'staff2', role: 'member', kind: 'staff', permissionRoleId: 10 }];
    mount(2); await flush();
    await chooseRoleOption('По умолчанию (без доп. роли)');
    button('Сохранить').click(); await flush();
    expect(req).toHaveBeenCalledWith('/api/permission-role-users/2', {
      method: 'PUT',
      body: JSON.stringify({ roleId: null }),
    });
  });

  it('распознаёт встроенный пресет по названию роли, даже если API не вернул key', async () => {
    roles = [{ id: 21, name: 'Техподдержка · 1-я линия', kind: 'custom', active: true, rules: [] }];
    mount(null); await flush();
    await input('uf-login', 'l1.nokey');
    await input('uf-name', 'Светлана');
    await input('uf-password', 'secure1234');
    await chooseRoleOption('Техподдержка · 1-я линия');
    button('Создать пользователя').click(); await flush();
    const post = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/admin/users' && init?.method === 'POST');
    expect(JSON.parse(post?.[1]?.body as string).sections).toEqual(['overview', 'channels', 'mail']);
    expect(req).toHaveBeenCalledWith('/api/permission-role-users/99', {
      method: 'PUT',
      body: JSON.stringify({ roleId: 21 }),
    });
  });

  it('корректно скрывает селектор роли прав при 403 для ограниченного администратора', async () => {
    vi.mocked(req).mockImplementation(async (url, init) => {
      if (url === '/api/permission-roles') throw new Error('HTTP 403');
      if (url === '/api/admin/users' && !init?.method) return users;
      if (url === '/api/teams' || url.endsWith('/keys')) return [];
      return users[0];
    });
    mount(2); await flush();
    expect(host?.querySelector('[role="combobox"][aria-label="Роль прав доступа"]')).toBeNull();
    expect(host?.querySelector<HTMLInputElement>('#uf-name')?.value).toBe('Анна');
    button('Сохранить').click(); await flush();
    expect(vi.mocked(req).mock.calls.some(([url]) => url.startsWith('/api/permission-role-users/'))).toBe(false);
  });
});
