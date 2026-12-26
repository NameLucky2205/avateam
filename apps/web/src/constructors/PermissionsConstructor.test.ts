// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const apiMocks = vi.hoisted(() => ({
  objectPermissions: vi.fn(),
  objectType: vi.fn(),
  fieldPermissions: vi.fn(),
  setRowScopes: vi.fn(),
  setFieldPermissions: vi.fn(),
}));

vi.mock('../api', () => ({ api: apiMocks }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('./PermissionRolesPanel.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { __esModule: true, default: defineComponent({ setup: () => () => h('div', { 'data-roles-panel': '' }) }) };
});

import PermissionsConstructor from './PermissionsConstructor.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await new Promise((done) => setTimeout(done, 0)); await nextTick(); };

function mount() {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(PermissionsConstructor, { objectTypeKey: 'deal' }) });
  app.mount(host);
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.objectPermissions.mockResolvedValue([
    { role: 'admin', canView: true, canCreate: true, canEdit: true, canDelete: true, rowScope: 'own' },
    { role: 'member', canView: true, canCreate: true, canEdit: false, canDelete: false, rowScope: 'team' },
  ]);
  apiMocks.objectType.mockResolvedValue({
    id: 1,
    key: 'deal',
    name: 'Сделка',
    base: 'task',
    fields: [
      { id: 10, key: 'budget', name: 'Бюджет', type: 'number', position: 1 },
    ],
  });
  apiMocks.fieldPermissions.mockResolvedValue([
    { fieldKey: 'budget', role: 'admin', canView: false, canEdit: false },
    { fieldKey: 'budget', role: 'member', canView: true, canEdit: true },
  ]);
  apiMocks.setRowScopes.mockImplementation(async (_key, rows) => rows);
  apiMocks.setFieldPermissions.mockImplementation(async (_key, rows) => rows);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('PermissionsConstructor: честное отображение ограничений admin vs member', () => {
  it('помечает и блокирует admin в «Видимости записей» и «Правах на поля», сохраняя редактирование для Участника', async () => {
    mount();
    await flush();

    const note = 'Администратор всегда видит все записи и поля; настройка действует для роли «Сотрудник»';
    expect(host?.textContent).toContain(note);

    // Объектные права для admin остаются редактируемыми.
    const adminViewObj = host!.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="Администратор: Просмотр"]');
    expect(adminViewObj).not.toBeNull();
    expect(adminViewObj!.disabled).toBe(false);

    // Видимость записей: у admin селект заблокирован, у member — активен.
    const adminScope = host!.querySelector<HTMLButtonElement>('[role="combobox"][aria-label*="Администратор: видимость записей"]');
    const memberScope = host!.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Участник: видимость записей"]');
    expect(adminScope).not.toBeNull();
    expect(adminScope!.disabled).toBe(true);
    expect(memberScope).not.toBeNull();
    expect(memberScope!.disabled).toBe(false);

    // Права на поля: у admin оба чекбокса отмечены и disabled, у member — интерактивны.
    const adminFieldView = host!.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="Бюджет · Администратор: просмотр (всегда разрешено)"]');
    const adminFieldEdit = host!.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="Бюджет · Администратор: редактирование (всегда разрешено)"]');
    const memberFieldView = host!.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="Бюджет · Участник: просмотр"]');
    const memberFieldEdit = host!.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="Бюджет · Участник: редактирование"]');

    expect(adminFieldView?.disabled).toBe(true);
    expect(adminFieldView?.getAttribute('aria-checked')).toBe('true');
    expect(adminFieldEdit?.disabled).toBe(true);
    expect(adminFieldEdit?.getAttribute('aria-checked')).toBe('true');

    expect(memberFieldView?.disabled).toBe(false);
    expect(memberFieldEdit?.disabled).toBe(false);

    // Снимаем просмотр у Участника — должна автоматически сняться и правка, а у admin при сохранении уйти true/all.
    memberFieldView!.click();
    await nextTick();
    expect(memberFieldView!.getAttribute('aria-checked')).toBe('false');
    expect(memberFieldEdit!.getAttribute('aria-checked')).toBe('false');

    const saveBtn = Array.from(host!.querySelectorAll('button')).find((b) => b.textContent?.includes('Сохранить'))!;
    saveBtn.click();
    await flush();

    expect(apiMocks.setRowScopes).toHaveBeenCalledWith('deal', expect.arrayContaining([
      expect.objectContaining({ role: 'admin', rowScope: 'all' }),
      expect.objectContaining({ role: 'member', rowScope: 'team' }),
    ]));
    expect(apiMocks.setFieldPermissions).toHaveBeenCalledWith('deal', [
      { fieldKey: 'budget', role: 'admin', canView: true, canEdit: true },
      { fieldKey: 'budget', role: 'member', canView: false, canEdit: false },
    ]);
  });
});
