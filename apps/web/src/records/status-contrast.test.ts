import { describe, expect, it } from 'vitest';
import { contrastRatio, solidBadgeColors } from './status-contrast';

describe('solidBadgeColors — гарантированный WCAG AA (>= 4.5:1) для бейджей статусов', () => {
  const qaColors = [
    '#f0ad4e', // В работе (1.91:1 с белым)
    '#4bacc6', // Обработка (2.57:1 с белым)
    '#3d85c6', // Новое (3.84:1 с белым)
    '#777777', // прежний серый фолбэк (4.48:1)
    '#5cb85c',
    '#d9534f',
    '#facc15',
    '#22c55e',
    '#3b82f6',
    '#000000',
    '#ffffff',
    '#808080',
    '#999',
    null,
    undefined,
    '',
    'invalid',
  ];

  it('обеспечивает контраст >= 4.5:1 для всех проблемных и крайних цветов', () => {
    for (const raw of qaColors) {
      const { background, color } = solidBadgeColors(raw);
      expect(contrastRatio(color, background), `${String(raw)} -> ${color} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('для светлых/жёлто-голубых статусов использует тёмный текст #111827, сохраняя исходный фон', () => {
    expect(solidBadgeColors('#f0ad4e')).toEqual({ background: '#f0ad4e', color: '#111827' });
    expect(solidBadgeColors('#4bacc6')).toEqual({ background: '#4bacc6', color: '#111827' });
  });

  it('для тёмных и средних цветов оставляет белый текст, при необходимости слегка затемняя фон', () => {
    const blue = solidBadgeColors('#3d85c6');
    expect(blue.color).toBe('#ffffff');
    expect(contrastRatio(blue.color, blue.background)).toBeGreaterThanOrEqual(4.5);

    const darkGreen = solidBadgeColors('#147e34');
    expect(darkGreen).toEqual({ background: '#147e34', color: '#ffffff' });
  });
});
