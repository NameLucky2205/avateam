// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, type App } from 'vue';
import { Button } from '@/components/ui/button';
import { Banner } from '.';

let app: App | null = null;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('UI-Kit v2.3 Banner', () => {
  it('ставит role="alert" для danger/warning и role="status" для info/success/neutral на контрастных --tone-* токенах', () => {
    for (const [tone, expectedRole] of [
      ['neutral', 'status'],
      ['info', 'status'],
      ['success', 'status'],
      ['warning', 'alert'],
      ['danger', 'alert'],
    ] as const) {
      host.innerHTML = '';
      app?.unmount();
      app = createApp({
        render: () => h(Banner, { tone, title: `Заголовок ${tone}` }, () => 'Описание'),
      });
      app.mount(host);
      const el = host.querySelector<HTMLElement>(`[data-tone="${tone}"]`);
      expect(el?.getAttribute('role')).toBe(expectedRole);
      expect(el?.className).toContain(`bg-[var(--tone-${tone}-bg)]`);
      expect(el?.className).toContain(`text-[var(--tone-${tone}-fg)]`);
      expect(el?.className).toContain(`border-[var(--tone-${tone}-border)]`);
    }
  });

  it('поддерживает слот actions и кнопку закрытия через DS Button', () => {
    let dismissed = false;
    app = createApp({
      render: () =>
        h(
          Banner,
          { tone: 'warning', title: 'Осталось мало позиций', dismissible: true, onDismiss: () => { dismissed = true; } },
          {
            default: () => '2 позиции ниже минимального остатка.',
            actions: () => h(Button, { type: 'button', variant: 'outline', size: 'xs' }, () => 'Открыть'),
          },
        ),
    });
    app.mount(host);

    const buttons = host.querySelectorAll('button');
    expect(buttons.length).toBe(2);
    const closeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Скрыть уведомление"]');
    expect(closeBtn).not.toBeNull();
    closeBtn!.click();
    expect(dismissed).toBe(true);
  });
});
