// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({ req: vi.fn() }));
vi.mock('@/http', () => ({ req: mocks.req }));
vi.mock('@/auth', async () => ({ currentUser: (await import('vue')).ref({ id: 1, role: 'owner' }) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/ui/dialog', async () => {
  const { defineComponent: def, h: createEl } = await import('vue');
  const slot = def({ setup: (_, { slots }) => () => createEl('div', slots.default?.()) });
  return { Dialog: slot, DialogContent: slot, DialogHeader: slot, DialogTitle: slot, DialogDescription: slot };
});

import UserActivityDialog from './UserActivityDialog.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };

async function pickSelect(ariaLabel: string, optionText: string): Promise<void> {
  const trigger = host!.querySelector<HTMLButtonElement>(`[role="combobox"][aria-label="${ariaLabel}"]`)!;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  await flush();
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent?.trim() === optionText);
  expect(option, `Опция «${optionText}» должна присутствовать`).toBeTruthy();
  option!.focus();
  option!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  await flush();
}

beforeEach(() => {
  mocks.req.mockReset().mockResolvedValue({
    user: { id: 9, login: 'ivan', name: 'Иван', surname: 'Иванов', role: 'member' },
    summary: { loginCount: 1, activeDays: 1, viewCount: 2, actionCount: 3 },
    items: [],
    hasMore: false,
    sessionCount: 0,
    sessions: [],
  });
});
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; host = undefined; });

describe('UserActivityDialog', () => {
  it('переключает период и тип событий через UI Kit Select без нативных <select>', async () => {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(defineComponent({
      setup: () => () => h(UserActivityDialog, { userId: 9, login: 'ivan' }),
    }));
    app.mount(host);
    await flush();

    expect(host.querySelector('select')).toBeNull();
    expect(mocks.req).toHaveBeenCalledWith('/api/admin/users/9/activity?days=30&kind=all&page=1');

    await pickSelect('Период активности', '90 дней');
    expect(mocks.req).toHaveBeenLastCalledWith('/api/admin/users/9/activity?days=90&kind=all&page=1');

    await pickSelect('Тип событий', 'Действия');
    expect(mocks.req).toHaveBeenLastCalledWith('/api/admin/users/9/activity?days=90&kind=action&page=1');
  });
});
