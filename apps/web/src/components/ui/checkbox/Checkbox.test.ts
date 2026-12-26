// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import Checkbox from './Checkbox.vue';

let app: App | null = null;
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ''; });

async function mount(checked: boolean): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(Checkbox, { modelValue: checked, 'aria-label': 'Выбрать' }) });
  app.mount(host);
  for (let i = 0; i < 5; i++) await nextTick();
  return host;
}

// Жалоба владельца 09.12.2026: галочка «выбрать всё» в почте на долю секунды
// видна, потом превращается в полоску. Двухцветный значок рисовал короткую
// ножку акцентом (индиго #5760e7) — на синем фоне отмеченного флажка (#0075ca)
// она пропадала, когда фон дозаливался. Правило «на заливке акцент = цвет
// текста» флажок не ловит: его заливка — data-[state=checked]:bg-primary.
describe('флажок', () => {
  it('отмеченный рисует галочку одним цветом — обе ножки видны на синем', async () => {
    const host = await mount(true);
    const svg = host.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute('data-icon-name')).toBe('check');
    expect(svg!.getAttribute('data-icon-variant')).toBe('mono');
    const markup = svg!.innerHTML;
    expect(markup).not.toContain('--color-icon-accent');
    // Обе ножки — в mono-режиме (stroke="currentColor" + accent в currentColor через [data-icon-variant="mono"]).
    expect(markup).toMatch(/stroke="currentColor"/);
    expect(svg!.querySelector('.v5b-gi-stroke path')).not.toBeNull();
    expect(svg!.querySelector('.v5b-gi-accent path')).not.toBeNull();
  });

  it('неотмеченный галочку не рисует', async () => {
    const host = await mount(false);
    expect(host.querySelector('svg')).toBeNull();
  });

  it('имеет кликабельную цель не меньше 24×24px (size-6, WCAG 2.5.8)', async () => {
    const host = await mount(false);
    const btn = host.querySelector<HTMLElement>('[role="checkbox"]');
    expect(btn).not.toBeNull();
    expect(btn!.classList.contains('size-6')).toBe(true);
  });
});
