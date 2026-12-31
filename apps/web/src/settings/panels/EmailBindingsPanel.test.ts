// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { AuthUser } from '@/auth';

const mocks = vi.hoisted(() => ({
  req: vi.fn(),
  search: vi.fn(),
}));

const authState = vi.hoisted(() => ({
  user: null as { value: AuthUser | null } | null,
}));

vi.mock('@/auth', async () => {
  const { ref: vueRef } = await import('vue');
  const currentUser = vueRef<AuthUser | null>(null);
  authState.user = currentUser;
  return { currentUser };
});

vi.mock('../../http', () => ({ req: mocks.req }));
vi.mock('../../api', () => ({ api: { search: mocks.search } }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/lib/action-help', () => ({
  confirmAction: vi.fn(async () => true),
}));

import EmailBindingsPanel from './EmailBindingsPanel.vue';

let host: HTMLDivElement;
let app: App;

const flush = async () => {
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};

async function mountPanel() {
  app = createApp(EmailBindingsPanel);
  app.mount(host);
  await flush();
}

const SAMPLE_BINDINGS = [
  {
    id: 1,
    targetType: 'record',
    targetId: 101,
    targetTitle: 'Доступная задача',
    address: 'support@example.com',
    config: { createCommentsFromBody: true },
    isActive: true,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  mocks.req.mockResolvedValue(SAMPLE_BINDINGS);
  mocks.search.mockResolvedValue([]);
});

afterEach(() => {
  app.unmount();
  host.remove();
});

describe('#637 EmailBindingsPanel role-gated management controls', () => {
  it('hides create/edit/toggle/delete controls for member while displaying scoped bindings', async () => {
    authState.user!.value = { id: 10, login: 'member', name: 'Member', role: 'member' };
    await mountPanel();

    expect(mocks.req).toHaveBeenCalledWith('/api/email-bindings');
    expect(host.textContent).toContain('support@example.com');
    expect(host.textContent).toContain('Доступная задача');
    expect(host.textContent).not.toContain('Привязать адрес');
    expect(host.querySelector('button[aria-label="Настроить"]')).toBeNull();
    expect(host.querySelector('button[aria-label="Удалить"]')).toBeNull();
    expect(host.querySelector('button[aria-label="Отключить приём"]')).toBeNull();
  });

  it('hides management controls for restricted admin with custom permissionRoleId', async () => {
    authState.user!.value = {
      id: 11, login: 'limited-admin', name: 'Limited Admin', role: 'admin', permissionRoleId: 5,
    };
    await mountPanel();

    expect(host.textContent).not.toContain('Привязать адрес');
    expect(host.querySelector('button[aria-label="Настроить"]')).toBeNull();
  });

  it('shows management controls for owner and unrestricted admin', async () => {
    authState.user!.value = {
      id: 1, login: 'owner', name: 'Owner', role: 'owner', permissionRoleId: null,
    };
    await mountPanel();

    expect(host.textContent).toContain('Привязать адрес');
    expect(host.querySelector('button[aria-label="Настроить"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Удалить"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Отключить приём"]')).not.toBeNull();
  });
});
