// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, type App } from 'vue';
import { Button, buttonVariants } from '.';

let app: App | null = null;
let host: HTMLElement;

function mountButton(props: Record<string, unknown> = {}, label = 'Создать'): HTMLButtonElement {
  app = createApp({ render: () => h(Button, props, () => label) });
  app.mount(host);
  const el = host.querySelector('button');
  if (!el) throw new Error('Button did not render a <button> element');
  return el;
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('UI-Kit v2.2 Button — 6 состояний, плотности и токены V5-B', () => {
  it('рендерит вариант default с data-variant и высотой по токену плотности', () => {
    const btn = mountButton();
    expect(btn.dataset.variant).toBe('default');
    expect(btn.dataset.selected).toBeUndefined();
    expect(btn.className).toContain('bg-primary');
    expect(btn.className).toContain('h-[var(--v5b-density-control-h,2.25rem)]');
    expect(btn.className).toContain('focus-visible:focus-ring');
  });

  it('включает V5-B состояние Selected через prop selected или aria-pressed только для enabled-кнопок и с контрастным text-text-accent', () => {
    const btn = mountButton({ variant: 'outline', selected: true }, 'Фильтры');
    expect(btn.dataset.variant).toBe('outline');
    expect(btn.dataset.selected).toBe('true');
    expect(btn.className).toContain('enabled:data-[selected=true]:bg-[var(--v5b-selected-bg)]');
    expect(btn.className).toContain('enabled:data-[selected=true]:border-[var(--v5b-selected-border)]');
    expect(btn.className).toContain('enabled:data-[selected=true]:text-text-accent');
    expect(btn.className).toContain('enabled:aria-[pressed=true]:bg-[var(--v5b-selected-bg)]');
  });

  it('поддерживает все размеры включая компактные xs, icon-sm и icon-xs', () => {
    expect(buttonVariants({ size: 'xs' })).toContain('h-7');
    expect(buttonVariants({ size: 'sm' })).toContain('h-8');
    expect(buttonVariants({ size: 'icon' })).toContain('w-[var(--v5b-density-control-h,2.25rem)]');
    expect(buttonVariants({ size: 'icon-sm' })).toContain('h-8 w-8');
    expect(buttonVariants({ size: 'icon-xs' })).toContain('h-7 w-7');
  });

  it('не перебивает размер 3-слойных GlassIcon правилом size-4 для обычных svg', () => {
    const classes = buttonVariants({ variant: 'ghost' });
    expect(classes).toContain('[&_svg:not(.v5b-glass-icon)]:size-4');
  });

  it('для всех вариантов кнопки содержит явное состояние Disabled из матрицы UI-Kit', () => {
    for (const variant of ['default', 'destructive', 'destructive-soft', 'outline', 'secondary'] as const) {
      const classes = buttonVariants({ variant });
      expect(classes, variant).toContain('disabled:bg-surface-subtle');
      expect(classes, variant).toContain('disabled:border-border');
    }
  });

  it('поддерживает мягкий вариант destructive-soft на контрастных токенах UI-Kit v2.3', () => {
    const btn = mountButton({ variant: 'destructive-soft', size: 'sm' }, 'Удалить');
    expect(btn.dataset.variant).toBe('destructive-soft');
    expect(btn.className).toContain('bg-[var(--v5b-destructive-soft-bg)]');
    expect(btn.className).toContain('text-[var(--v5b-destructive-soft-fg)]');
    expect(btn.className).toContain('border-[var(--v5b-destructive-soft-border)]');
  });
});
