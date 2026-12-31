// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { SegmentedControl, type SegmentedOption } from '.';

let app: App | null = null;
let host: HTMLElement;

const OPTIONS: readonly SegmentedOption<'day' | 'week' | 'month'>[] = [
  { value: 'day', label: 'День' },
  { value: 'week', label: 'Неделя', badge: 5 },
  { value: 'month', label: 'Месяц' },
];

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('UI-Kit v2.3 SegmentedControl', () => {
  it('работает в режиме radio с aria-checked, data-selected и стрелочной навигацией', async () => {
    const val = ref<'day' | 'week' | 'month'>('day');
    app = createApp({
      render: () =>
        h(SegmentedControl, {
          modelValue: val.value,
          'onUpdate:modelValue': (next: string | number) => { val.value = next as 'day' | 'week' | 'month'; },
          options: OPTIONS,
          ariaLabel: 'Период',
        }),
    });
    app.mount(host);

    const group = host.querySelector('[role="radiogroup"]');
    expect(group?.getAttribute('aria-label')).toBe('Период');
    const btns = [...host.querySelectorAll<HTMLButtonElement>('button[role="radio"]')];
    expect(btns.length).toBe(3);
    expect(btns[0]?.getAttribute('aria-checked')).toBe('true');
    expect(btns[0]?.dataset.selected).toBe('true');
    expect(btns[0]?.tabIndex).toBe(0);
    expect(btns[1]?.tabIndex).toBe(-1);

    btns[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await nextTick();
    expect(val.value).toBe('week');
    expect(btns[1]?.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(btns[1]);
  });

  it('поддерживает режим tab (role=tablist/tab, aria-selected) и пропускает disabled-опции', async () => {
    const val = ref<'a' | 'b' | 'c'>('a');
    app = createApp({
      render: () =>
        h(SegmentedControl, {
          modelValue: val.value,
          'onUpdate:modelValue': (next: string | number) => { val.value = next as 'a' | 'b' | 'c'; },
          mode: 'tab',
          options: [
            { value: 'a', label: 'Открытые' },
            { value: 'b', label: 'Недоступно', disabled: true },
            { value: 'c', label: 'Закрытые' },
          ],
        }),
    });
    app.mount(host);

    expect(host.querySelector('[role="tablist"]')).not.toBeNull();
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    expect(tabs[1]?.disabled).toBe(true);

    tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await nextTick();
    expect(val.value).toBe('c');
    expect(document.activeElement).toBe(tabs[2]);
  });

  it('поддерживает режим toggle с aria-pressed', async () => {
    const val = ref<'cards' | 'chat'>('cards');
    app = createApp({
      render: () =>
        h(SegmentedControl, {
          modelValue: val.value,
          'onUpdate:modelValue': (next: string | number) => { val.value = next as 'cards' | 'chat'; },
          mode: 'toggle',
          options: [
            { value: 'cards', label: 'Письма' },
            { value: 'chat', label: 'Чат' },
          ],
        }),
    });
    app.mount(host);

    const btns = [...host.querySelectorAll<HTMLButtonElement>('button')];
    expect(btns[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(btns[1]?.getAttribute('aria-pressed')).toBe('false');
    btns[1]!.click();
    await nextTick();
    expect(val.value).toBe('chat');
    expect(btns[1]?.getAttribute('aria-pressed')).toBe('true');
  });

  it.each([
    ['xs', 'h-7'],
    ['sm', 'h-8'],
    ['default', 'h-[var(--v5b-density-control-h,2.25rem)]'],
  ] as const)('выдерживает единую высоту %s (%s), flex-nowrap и badge >= 12px', async (size, expectedHeight) => {
    const val = ref<'day' | 'week' | 'month'>('day');
    app = createApp({
      render: () =>
        h(SegmentedControl, {
          modelValue: val.value,
          'onUpdate:modelValue': (next: string | number) => { val.value = next as 'day' | 'week' | 'month'; },
          options: OPTIONS,
          size,
        }),
    });
    app.mount(host);
    await nextTick();

    const group = host.querySelector<HTMLElement>('[role="radiogroup"]')!;
    expect(group.classList.contains('flex-nowrap')).toBe(true);
    expect(group.classList.contains('flex-wrap')).toBe(false);
    expect(group.classList.contains(expectedHeight)).toBe(true);
    for (const btn of group.querySelectorAll<HTMLButtonElement>('button')) {
      expect(btn.classList.contains('h-full')).toBe(true);
    }
    const badge = group.querySelector<HTMLElement>('.tabular-nums')!;
    expect(badge.classList.contains('text-xs')).toBe(true);
    expect(badge.classList.contains('text-[11px]')).toBe(false);
  });
});
