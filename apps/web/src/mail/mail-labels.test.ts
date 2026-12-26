// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { CARD_BG_DARK, CARD_BG_LIGHT, contrastRatio, PAGE_BG_DARK } from '../color-scheme';
import { compositeOver, LABEL_COLORS, labelSoftStyle } from './mail-labels';

function parseRgba(value: string): { hex: string; alpha: number } {
  const m = value.match(/^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([0-9.]+)\)$/);
  if (!m) throw new Error(`Expected rgba(...), got ${value}`);
  const hex = `#${[m[1], m[2], m[3]]
    .map((n) => Number(n).toString(16).padStart(2, '0'))
    .join('')}`;
  return { hex, alpha: Number(m[4]) };
}

describe('mail-labels: WCAG AA контраст мягких чипов (W2-01)', () => {
  const ALL_COLORS = [
    ...LABEL_COLORS,
    '#000000',
    '#ffffff',
    '#ffff00',
    '#00ff00',
    '#0000ff',
    '#ff0000',
    '#f59e0b',
    '#10b981',
    'invalid',
  ];

  const lightSurfaces = ['#ffffff', CARD_BG_LIGHT, '#e6f1fb'];
  const darkSurfaces = [CARD_BG_DARK, PAGE_BG_DARK, '#262f3d'];

  for (const hex of ALL_COLORS) {
    it(`цвет ${hex} проходит WCAG AA (≥ 4.5:1) в светлой теме`, () => {
      const style = labelSoftStyle({ color: hex }, false);
      const { hex: tint, alpha } = parseRgba(style.backgroundColor ?? '');
      expect(alpha).toBeCloseTo(0.12, 2);
      for (const surface of lightSurfaces) {
        const effectiveBg = compositeOver(tint, alpha, surface);
        const ratio = contrastRatio(style.color ?? '', effectiveBg);
        expect(ratio, `${hex} light on ${surface}: fg=${style.color} bg=${effectiveBg}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`цвет ${hex} проходит WCAG AA (≥ 4.5:1) в тёмной теме`, () => {
      const style = labelSoftStyle({ color: hex }, true);
      const { hex: tint, alpha } = parseRgba(style.backgroundColor ?? '');
      expect(alpha).toBeCloseTo(0.18, 2);
      for (const surface of darkSurfaces) {
        const effectiveBg = compositeOver(tint, alpha, surface);
        const ratio = contrastRatio(style.color ?? '', effectiveBg);
        expect(ratio, `${hex} dark on ${surface}: fg=${style.color} bg=${effectiveBg}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
