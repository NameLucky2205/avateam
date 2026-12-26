// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, type App } from 'vue';
import { Button } from '@/components/ui/button';
import { Toolbar, ToolbarGroup, ToolbarSeparator } from '.';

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

describe('UI-Kit v2.3 Toolbar', () => {
  it('рендерит role="toolbar" с группами, разделителем и тональной поверхностью default', () => {
    app = createApp({
      render: () =>
        h(Toolbar, { ariaLabel: 'Панель реестра' }, () => [
          h(ToolbarGroup, null, () => h(Button, { type: 'button', variant: 'outline', size: 'sm' }, () => 'Фильтр')),
          h(ToolbarSeparator),
          h(ToolbarGroup, { align: 'end' }, () => h(Button, { type: 'button', size: 'sm' }, () => 'Создать')),
        ]),
    });
    app.mount(host);

    const bar = host.querySelector<HTMLElement>('[role="toolbar"]');
    expect(bar?.getAttribute('aria-label')).toBe('Панель реестра');
    expect(bar?.dataset.toolbarVariant).toBe('default');
    expect(bar?.className).toContain('bg-[var(--v5b-toolbar-bg)]');
    expect(host.querySelector('[role="separator"][aria-orientation="vertical"]')).not.toBeNull();
    const groups = host.querySelectorAll('[role="toolbar"] > div');
    expect(groups[1]?.className).toContain('ml-auto');
  });

  it('поддерживает вариант selection (массовые действия) с V5-B токенами выделения и sticky', () => {
    app = createApp({
      render: () =>
        h(Toolbar, { variant: 'selection', sticky: true, ariaLabel: 'Массовые действия' }, () => 'Выбрано: 3'),
    });
    app.mount(host);

    const bar = host.querySelector<HTMLElement>('[role="toolbar"]');
    expect(bar?.dataset.toolbarVariant).toBe('selection');
    expect(bar?.className).toContain('bg-[var(--v5b-selected-bg)]');
    expect(bar?.className).toContain('border-[var(--v5b-selected-border)]');
    expect(bar?.className).toContain('text-text-accent');
    expect(bar?.className).toContain('sticky');
  });
});
