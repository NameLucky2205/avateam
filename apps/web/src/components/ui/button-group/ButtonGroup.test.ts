// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, type App } from 'vue';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '.';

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

describe('UI-Kit v2.3 ButtonGroup', () => {
  it('рендерит горизонтальную связанную группу role="group" с подъёмом фокуса и схлопыванием границ', () => {
    app = createApp({
      render: () =>
        h(ButtonGroup, { ariaLabel: 'Действия с текстом' }, () => [
          h(Button, { type: 'button', variant: 'outline', size: 'sm' }, () => 'Копировать'),
          h(Button, { type: 'button', variant: 'outline', size: 'sm' }, () => 'Вставить'),
        ]),
    });
    app.mount(host);

    const group = host.querySelector<HTMLElement>('[role="group"]');
    expect(group).not.toBeNull();
    expect(group?.getAttribute('aria-label')).toBe('Действия с текстом');
    expect(group?.dataset.orientation).toBe('horizontal');
    expect(group?.dataset.attached).toBe('true');
    expect(group?.className).toContain('[&>*:focus-visible]:z-10!');
    expect(group?.className).toContain('[&>*:not(:first-child)]:-ml-px');
    expect(group?.querySelectorAll('button').length).toBe(2);
  });

  it('поддерживает вертикальную ориентацию и раздельный режим attached=false', () => {
    app = createApp({
      render: () =>
        h(ButtonGroup, { orientation: 'vertical', attached: false }, () => [
          h(Button, { type: 'button', variant: 'outline' }, () => 'Первый'),
          h(Button, { type: 'button', variant: 'outline' }, () => 'Второй'),
        ]),
    });
    app.mount(host);

    const group = host.querySelector<HTMLElement>('[role="group"]');
    expect(group?.dataset.orientation).toBe('vertical');
    expect(group?.dataset.attached).toBe('false');
    expect(group?.className).toContain('flex-col');
    expect(group?.className).toContain('gap-1.5');
    expect(group?.className).not.toContain('-mt-px');
  });
});
