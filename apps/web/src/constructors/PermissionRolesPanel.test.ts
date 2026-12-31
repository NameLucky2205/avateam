// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  req: vi.fn(),
  objectTypes: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../http', () => ({ req: mocks.req }));
vi.mock('../api', () => ({ api: { objectTypes: mocks.objectTypes } }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

import PermissionRolesPanel from './PermissionRolesPanel.vue';
import { permissionRolesApi } from './permission-roles-api';

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.objectTypes.mockResolvedValue([{ id: 10, key: 'task', name: 'Задача' }]);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe('PermissionRolesPanel & permissionRolesApi: повторное сохранение роли без roleId (#769)', () => {
  it('permissionRolesApi.save очищает лишнее поле roleId в правилах перед PUT', async () => {
    mocks.req.mockResolvedValueOnce({ ok: true });
    await permissionRolesApi.save({
      id: 5,
      name: 'Поддержка',
      kind: 'custom',
      active: true,
      rules: [{
        roleId: 5,
        objectTypeId: 10,
        canView: true,
        canCreate: false,
        canEdit: false,
        canDelete: false,
        rowScope: 'own',
      } as never],
    });

    expect(mocks.req).toHaveBeenCalledWith('/api/permission-roles/5', {
      method: 'PUT',
      body: JSON.stringify({
        name: 'Поддержка',
        active: true,
        rules: [{
          objectTypeId: 10,
          canView: true,
          canCreate: false,
          canEdit: false,
          canDelete: false,
          rowScope: 'own',
        }],
      }),
    });
  });

  it('позволяет сохранить роль дважды, даже если сервер вернул правила с roleId', async () => {
    let storedRole = {
      id: 5,
      name: 'Поддержка',
      kind: 'custom' as const,
      active: true,
      rules: [{
        roleId: 5,
        objectTypeId: 10,
        canView: false,
        canCreate: false,
        canEdit: false,
        canDelete: false,
        rowScope: 'own' as 'all' | 'own' | 'team',
      }],
    };
    const putBodies: Array<{ name: string; active: boolean; rules: Array<Record<string, unknown>> }> = [];

    mocks.req.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/permission-roles' && (!init || !init.method || init.method === 'GET')) {
        return [structuredClone(storedRole)];
      }
      if (url === '/api/permission-role-users') return [];
      if (url === '/api/permission-audit?limit=50') return [];
      if (url === '/api/permission-roles/5' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { name: string; active: boolean; rules: Array<Record<string, unknown>> };
        for (const rule of body.rules) {
          if ('roleId' in rule) throw new Error('Unrecognized key(s) in object: roleId');
        }
        putBodies.push(body);
        storedRole = {
          ...storedRole,
          name: body.name,
          active: body.active,
          rules: body.rules.map((r) => ({
            roleId: 5,
            objectTypeId: Number(r.objectTypeId),
            canView: Boolean(r.canView),
            canCreate: Boolean(r.canCreate),
            canEdit: Boolean(r.canEdit),
            canDelete: Boolean(r.canDelete),
            rowScope: r.rowScope as 'own' | 'team' | 'all',
          })),
        };
        return { ok: true };
      }
      return [];
    });

    host = document.createElement('div');
    document.body.append(host);
    app = createApp(PermissionRolesPanel);
    app.mount(host);
    await flush();

    const saveBtn = () => [...host!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Сохранить роль')!;
    // После загрузки (даже с roleId от сервера) форма не должна считаться изменённой.
    expect(saveBtn().disabled).toBe(true);

    // Первое сохранение: включаем просмотр.
    const viewCheckbox = host.querySelector<HTMLInputElement>('input[aria-label="Задача — Просмотр"]')!;
    viewCheckbox.checked = true;
    viewCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(saveBtn().disabled).toBe(false);
    saveBtn().click();
    await flush();

    // Второе сохранение: переименовываем роль и сохраняем повторно.
    expect(saveBtn().disabled).toBe(true);
    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Название роли"]')!;
    nameInput.value = 'Поддержка L2';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(saveBtn().disabled).toBe(false);
    saveBtn().click();
    await flush();

    expect(putBodies).toHaveLength(2);
    expect(putBodies[0]?.rules[0]).toEqual({
      objectTypeId: 10,
      canView: true,
      canCreate: false,
      canEdit: false,
      canDelete: false,
      rowScope: 'own',
    });
    expect(putBodies[1]?.name).toBe('Поддержка L2');
    expect('roleId' in (putBodies[1]?.rules[0] ?? {})).toBe(false);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});
