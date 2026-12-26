// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createApp, h } from 'vue';
import { nearestSize, sizeFromClass } from './create-icon';
import {
  Plus,
  Search,
  Trash2,
  X,
  Loader2,
  LoaderCircle,
  Filter,
  GlassIcon,
  GLASS_ICON_NAMES,
  glassIconForKey,
} from './index';
import * as generatedIcons from './icons.generated';

function render(vnode: () => ReturnType<typeof h>): SVGSVGElement {
  const el = document.createElement('div');
  createApp({ render: vnode }).mount(el);
  return el.querySelector('svg')!;
}

describe('значки ДС v3 поверх @avateam/design-kit (V5-B)', () => {
  it('выбирает ближайший нарисованный размер', () => {
    expect([12, 16, 18, 19, 20, 22, 23, 32].map(nearestSize)).toEqual([16, 16, 16, 20, 20, 20, 24, 24]);
  });

  it('читает размер из классов Tailwind', () => {
    expect(sizeFromClass('shrink-0 size-4')).toBe(16);
    expect(sizeFromClass('h-5 w-5')).toBe(20);
    expect(sizeFromClass('size-[18px]')).toBe(18);
    expect(sizeFromClass('text-primary')).toBeNull();
  });

  it('рендерит 3-слойный V5-B SVG 20×20 без layout reflow на mount; атрибуты проходят на svg', () => {
    const reflowSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    const svg = render(() => h(Plus, { class: 'size-4 text-muted-foreground', 'data-x': '1' }));
    expect(reflowSpy).not.toHaveBeenCalled();
    reflowSpy.mockRestore();

    expect(svg.getAttribute('viewBox')).toBe('0 0 20 20');
    expect(svg.getAttribute('width')).toBe('16');
    expect(svg.getAttribute('height')).toBe('16');
    expect(svg.getAttribute('data-icon-name')).toBe('plus');
    expect(svg.getAttribute('data-icon-variant')).toBeNull();
    expect(svg.querySelector('.v5b-gi-glass')).toBeTruthy();
    expect(svg.querySelector('.v5b-gi-stroke')).toBeTruthy();
    expect(svg.querySelector('.v5b-gi-accent')).toBeTruthy();
    expect(svg.getAttribute('class')).toContain('v5b-glass-icon');
    expect(svg.getAttribute('class')).toContain('ds-icon-plus');
    expect(svg.getAttribute('class')).toContain('size-4');
    expect(svg.getAttribute('data-x')).toBe('1');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
  });

  it('mono по пропсу выставляет data-icon-variant="mono", size задаёт габариты', () => {
    const svg = render(() => h(Plus, { variant: 'mono', size: 24 }));
    expect(svg.getAttribute('viewBox')).toBe('0 0 20 20');
    expect(svg.getAttribute('width')).toBe('24');
    expect(svg.getAttribute('height')).toBe('24');
    expect(svg.getAttribute('data-icon-variant')).toBe('mono');
  });

  it('color красит и акцент, а currentColor не перебивает утилиту цвета класса', () => {
    const red = render(() => h(Plus, { color: 'red' }));
    expect(red.style.color).toBe('red');
    expect(red.style.getPropertyValue('--v5b-gi-c0')).toBe('red');
    expect(red.style.getPropertyValue('--color-icon-accent')).toBe('red');

    const inherited = render(() => h(Search, { color: 'currentColor', class: 'text-emerald-600' }));
    expect(inherited.style.color).toBe('');
    expect(inherited.style.getPropertyValue('--v5b-gi-c0')).toBe('currentColor');
  });

  it('strokeWidth масштабирует толщину', () => {
    const svg = render(() => h(Plus, { size: 24, strokeWidth: 3, variant: 'mono' }));
    expect(svg.innerHTML).toContain('stroke-width="2.25"');
  });

  it('экспортирует все 237 иконок и 24 алиаса lucide (всего 261 экспорт)', () => {
    expect(Object.keys(generatedIcons)).toHaveLength(261);
    expect(Loader2).toBe(LoaderCircle);
    expect(Filter).toBeTruthy();
    expect(render(() => h(X)).getAttribute('data-icon-name')).toBe('x');
    expect(render(() => h(Trash2)).getAttribute('data-icon-name')).toBe('trash-2');
  });

  it('aria-label снимает aria-hidden', () => {
    const svg = render(() => h(Plus, { 'aria-label': 'Добавить' }));
    expect(svg.getAttribute('aria-hidden')).toBeNull();
  });

  it('выдаёт уникальные gradient id для нескольких экземпляров через useId()', () => {
    const el = document.createElement('div');
    createApp({ render: () => h('div', [h(Plus), h(Search)]) }).mount(el);
    const grads = [...el.querySelectorAll('linearGradient')].map((g) => g.getAttribute('id'));
    expect(grads).toHaveLength(2);
    expect(grads[0]).toBeTruthy();
    expect(grads[0]).not.toBe(grads[1]);
  });
});

describe('векторные стеклянные значки V5-B (GlassIcon)', () => {
  it('рендерит трёхслойный векторный SVG 20×20 с заданным размером, variant и aria-hidden', () => {
    const el = document.createElement('div');
    createApp({
      render: () => h('div', [
        h(GlassIcon, { name: 'sales', size: 28 }),
        h(GlassIcon, { name: 'check', size: 16, variant: 'mono' }),
      ]),
    }).mount(el);
    const svgs = [...el.querySelectorAll('svg.glass-icon')];
    expect(svgs).toHaveLength(2);
    expect(svgs[0]!.getAttribute('aria-hidden')).toBe('true');
    expect(svgs[0]!.getAttribute('viewBox')).toBe('0 0 20 20');
    expect(svgs[0]!.getAttribute('width')).toBe('28');
    expect(svgs[0]!.getAttribute('height')).toBe('28');
    expect(svgs[0]!.querySelector('.v5b-gi-glass')).toBeTruthy();
    expect(svgs[0]!.querySelector('.v5b-gi-stroke')).toBeTruthy();
    expect(svgs[0]!.querySelector('.v5b-gi-accent')).toBeTruthy();
    expect(svgs[1]!.getAttribute('data-icon-variant')).toBe('mono');
  });

  it('маппит ключевые разделы на полный набор из 257 значков V5-B и даёт фолбэк', () => {
    expect(GLASS_ICON_NAMES.length).toBe(257);
    expect(glassIconForKey('deal')).toBe('sales');
    expect(glassIconForKey('type:task')).toBe('tasks');
    expect(glassIconForKey('admin')).toBe('shield');
    expect(glassIconForKey('reports')).toBe('chart');
    expect(glassIconForKey('git-branch')).toBe('git-branch');
    expect(glassIconForKey('wallet')).toBe('wallet');
    expect(glassIconForKey('unknown-key', 'inbox')).toBe('inbox');
  });
});
