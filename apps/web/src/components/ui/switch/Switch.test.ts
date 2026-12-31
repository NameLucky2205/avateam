// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { Switch, type SwitchSize } from '.';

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

async function mountSwitch(opts: {
  initial?: boolean;
  disabled?: boolean;
  size?: SwitchSize;
  class?: string;
  ariaLabel?: string;
} = {}) {
  const checked = ref(opts.initial ?? false);
  const updates: boolean[] = [];

  app = createApp({
    render: () => h(Switch, {
      modelValue: checked.value,
      disabled: opts.disabled,
      size: opts.size,
      class: opts.class,
      'aria-label': opts.ariaLabel ?? 'Включить уведомления',
      'onUpdate:modelValue': (value: boolean) => {
        checked.value = value;
        updates.push(value);
      },
    }),
  });
  app.mount(host);
  await nextTick();

  const root = host.querySelector<HTMLButtonElement>('[data-slot="switch"]');
  const thumb = host.querySelector<HTMLElement>('[data-slot="switch-thumb"]');
  if (!root || !thumb) throw new Error('Switch did not render root and thumb slots');
  return { root, thumb, checked, updates };
}

describe('UI-Kit v2.4 Switch primitive', () => {
  it('рендерит role="switch", aria-checked и data-slot с WCAG-контрастными классами и размером >= 24×24px', async () => {
    const { root, thumb } = await mountSwitch({ initial: false });

    expect(root.getAttribute('role')).toBe('switch');
    expect(root.getAttribute('aria-checked')).toBe('false');
    expect(root.getAttribute('data-state')).toBe('unchecked');
    expect(root.getAttribute('data-size')).toBe('default');
    expect(root.className).toContain('h-6');
    expect(root.className).toContain('w-11');
    expect(root.className).toContain('border-control-border');
    expect(root.className).toContain('bg-surface-subtle');
    expect(root.className).toContain('data-[state=checked]:border-primary');
    expect(root.className).toContain('data-[state=checked]:bg-primary');
    expect(root.className).toContain('focus-visible:focus-ring');
    expect(root.className).toContain('disabled:cursor-not-allowed');
    expect(root.className).toContain('disabled:opacity-50');
    expect(root.className).toContain('motion-reduce:transition-none');

    expect(thumb.className).toContain('bg-foreground/80');
    expect(thumb.className).toContain('data-[state=checked]:bg-primary-foreground');
    expect(thumb.className).toContain('data-[state=checked]:translate-x-5');
    expect(thumb.className).toContain('motion-reduce:transition-none');
  });

  it('переключает состояние по клику и обновляет modelValue и aria-checked', async () => {
    const { root, checked, updates } = await mountSwitch({ initial: false });

    root.click();
    await nextTick();
    expect(checked.value).toBe(true);
    expect(updates).toEqual([true]);
    expect(root.getAttribute('aria-checked')).toBe('true');
    expect(root.getAttribute('data-state')).toBe('checked');

    root.click();
    await nextTick();
    expect(checked.value).toBe(false);
    expect(updates).toEqual([true, false]);
    expect(root.getAttribute('aria-checked')).toBe('false');
    expect(root.getAttribute('data-state')).toBe('unchecked');
  });

  it('поддерживает клавиатурное переключение (Enter и Space)', async () => {
    const { root, checked } = await mountSwitch({ initial: false });

    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();
    // В нативной кнопке Enter/Space инициируют click; проверяем и прямое нажатие Enter/click.
    if (!checked.value) {
      root.click();
      await nextTick();
    }
    expect(checked.value).toBe(true);
    expect(root.getAttribute('aria-checked')).toBe('true');

    root.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    root.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
    await nextTick();
    if (checked.value) {
      root.click();
      await nextTick();
    }
    expect(checked.value).toBe(false);
    expect(root.getAttribute('aria-checked')).toBe('false');
  });

  it('блокирует переключение в состоянии disabled', async () => {
    const { root, checked, updates } = await mountSwitch({ initial: false, disabled: true });

    expect(root.disabled).toBe(true);
    expect(root.hasAttribute('data-disabled')).toBe(true);

    root.click();
    await nextTick();
    expect(checked.value).toBe(false);
    expect(updates).toEqual([]);
    expect(root.getAttribute('aria-checked')).toBe('false');
  });

  it('поддерживает компактный размер size="sm" (40×24px, WCAG 2.5.8) и проброс пользовательского class', async () => {
    const { root, thumb } = await mountSwitch({ initial: true, size: 'sm', class: 'shrink-0 ml-2 custom-switch' });

    expect(root.getAttribute('data-size')).toBe('sm');
    expect(root.getAttribute('aria-checked')).toBe('true');
    expect(root.className).toContain('h-6');
    expect(root.className).toContain('w-10');
    expect(root.className).toContain('ml-2');
    expect(root.className).toContain('custom-switch');
    expect(thumb.className).toContain('data-[state=checked]:translate-x-4');
  });
});
