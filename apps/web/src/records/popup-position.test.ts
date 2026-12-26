import { describe, it, expect } from 'vitest';
import { popupPosition } from './popup-position';

/**
 * Положение всплывающего списка. Поле комментария стоит у нижнего края окна,
 * поэтому «всегда вниз» означает список, обрезанный краем экрана, — именно так
 * меню команд и выглядело.
 */
const viewport = { width: 1400, height: 900 };
const size = { width: 288, height: 260 };

describe('положение списка', () => {
  it('в середине экрана открывается вниз', () => {
    const p = popupPosition({ left: 300, top: 400, bottom: 420 }, size, viewport);
    expect(p.top).toBe(426);
  });

  it('у нижнего края открывается вверх, а не за экран', () => {
    // Каретка на 850-й строке: снизу осталось 50 px, список высотой 260 не влезет.
    const p = popupPosition({ left: 300, top: 830, bottom: 850 }, size, viewport);
    expect(p.top).toBe(830 - 260 - 6);
    expect(p.top).toBeGreaterThan(0);
  });

  it('не влезает ни снизу, ни сверху — прижимается к нижнему краю целиком', () => {
    const tall = { width: 288, height: 880 };
    const p = popupPosition({ left: 300, top: 500, bottom: 520 }, tall, viewport);
    expect(p.top).toBeGreaterThanOrEqual(6);
    expect(p.top + tall.height).toBeLessThanOrEqual(viewport.height);
  });

  it('у правого края сдвигается влево', () => {
    const p = popupPosition({ left: 1350, top: 300, bottom: 320 }, size, viewport);
    expect(p.left + size.width).toBeLessThanOrEqual(viewport.width);
  });

  it('у левого края не уходит в отрицательные координаты', () => {
    const p = popupPosition({ left: -40, top: 300, bottom: 320 }, size, viewport);
    expect(p.left).toBeGreaterThanOrEqual(0);
  });
});
