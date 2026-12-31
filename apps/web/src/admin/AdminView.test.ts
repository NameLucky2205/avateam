// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

vi.mock('../http', () => ({ req: vi.fn() }));
vi.mock('@/auth', async () => ({ currentUser: (await import('vue')).ref({ id: 1, role: 'owner', login: 'owner', name: 'Owner' }) }));
vi.mock('@/edition', () => ({ hasCapability: () => false }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: vi.fn(async () => true) }));
vi.mock('@/lib/confirm-dialog', () => ({ openPromptDialog: vi.fn(async () => null) }));
vi.mock('./BugConsole.vue', () => ({ default: defineComponent({ render: () => h('div') }) }));
vi.mock('../profile/UserAvatar.vue', () => ({ default: defineComponent({ props: ['userId', 'name'], render: () => h('span') }) }));
vi.mock('./UserForm.vue', () => ({
  default: defineComponent({
    props: ['userId'],
    emits: ['saved', 'changed', 'close'],
    setup(props, { emit }) {
      return () => h('div', { 'data-user-form': String(props.userId) }, [
        h('button', { type: 'button', 'data-emit-changed': '', onClick: () => emit('changed') }, 'Changed'),
        h('button', { type: 'button', 'data-emit-saved': '', onClick: () => emit('saved') }, 'Saved'),
        h('button', { type: 'button', 'data-emit-close': '', onClick: () => emit('close') }, 'Close'),
      ]);
    },
  }),
}));

import { req } from '../http';
import AdminView from './AdminView.vue';
import type { AdminUser } from './admin-types';

const makeUser = (id: number, patch: Partial<AdminUser> = {}): AdminUser => ({
  id, login: `u${id}`, name: `Имя${id}`, surname: '', email: null, role: 'member', kind: 'staff',
  isStaff: true, status: 'active', mailbox: null, description: '', sections: null,
  agent: { ownerId: null, ownerName: null, host: '', model: '' }, ...patch,
});

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('AdminView: реакция на changed / saved / close от UserForm (#680, #682)', () => {
  it('событие changed обновляет список пользователей без закрытия диалога UserForm', async () => {
    let userList = [makeUser(2, { login: 'qa.user', status: 'active' })];
    vi.mocked(req).mockImplementation(async (url) => {
      if (url === '/api/admin/users') return userList;
      if (url === '/api/admin/mailboxes') return [];
      if (url.startsWith('/api/admin/signup-requests')) return [];
      return [];
    });

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(AdminView) });
    app.mount(host);
    await flush();

    // Открываем редактирование пользователя 2.
    host.querySelector<HTMLButtonElement>('button[aria-label="Редактировать"]')?.click();
    await nextTick();
    expect(host.querySelector('[data-user-form="2"]')).not.toBeNull();

    // Имитируем деактивацию (#680) или частичное создание (#682): сервер обновил данные, UserForm эмитит changed.
    userList = [makeUser(2, { login: 'qa.user', status: 'disabled' }), makeUser(99, { login: 'created.partial' })];
    host.querySelector<HTMLButtonElement>('[data-emit-changed]')!.click();
    await flush();

    // Форма остаётся открытой, а таблица за ней уже обновилась.
    expect(host.querySelector('[data-user-form="2"]')).not.toBeNull();
    expect(host.textContent).toContain('Деактивирован');
    expect(host.textContent).toContain('created.partial');

    // Закрытие по «Отмена» закрывает диалог, список сохраняет обновлённые данные.
    host.querySelector<HTMLButtonElement>('[data-emit-close]')!.click();
    await nextTick();
    expect(host.querySelector('[data-user-form]')).toBeNull();
    expect(host.textContent).toContain('created.partial');
  });

  it('событие saved закрывает UserForm и перезагружает списки', async () => {
    let userList = [makeUser(2, { login: 'qa.user' })];
    vi.mocked(req).mockImplementation(async (url) => {
      if (url === '/api/admin/users') return userList;
      if (url === '/api/admin/mailboxes') return [];
      if (url.startsWith('/api/admin/signup-requests')) return [];
      return [];
    });

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(AdminView) });
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('button[aria-label="Редактировать"]')?.click();
    await nextTick();
    expect(host.querySelector('[data-user-form="2"]')).not.toBeNull();

    userList = [makeUser(2, { login: 'qa.user', name: 'Обновлённый' })];
    host.querySelector<HTMLButtonElement>('[data-emit-saved]')!.click();
    await flush();

    expect(host.querySelector('[data-user-form]')).toBeNull();
    expect(host.textContent).toContain('Обновлённый');
  });
});
