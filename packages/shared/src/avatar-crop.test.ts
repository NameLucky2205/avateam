import { describe, expect, it } from 'vitest';
import { clampAvatarCrop, DEFAULT_AVATAR_CROP, getAvatarCropRect } from './avatar-crop';

describe('одинаковый кадр аватара в браузере и на сервере', () => {
  it('вырезает центральный квадрат из горизонтального и вертикального фото', () => {
    expect(getAvatarCropRect(800, 400)).toEqual({ left: 200, top: 0, width: 400, height: 400 });
    expect(getAvatarCropRect(400, 800)).toEqual({ left: 0, top: 200, width: 400, height: 400 });
  });

  it('приближает относительно выбранного центра', () => {
    expect(getAvatarCropRect(800, 400, { centerX: 0.75, centerY: 0.5, zoom: 2 }))
      .toEqual({ left: 500, top: 100, width: 200, height: 200 });
  });

  it('при перемещении к краям оставляет кадр внутри оригинала', () => {
    expect(getAvatarCropRect(800, 400, { centerX: 0, centerY: 0, zoom: 2 }))
      .toEqual({ left: 0, top: 0, width: 200, height: 200 });
    expect(getAvatarCropRect(800, 400, { centerX: 1, centerY: 1, zoom: 2 }))
      .toEqual({ left: 600, top: 200, width: 200, height: 200 });
  });

  it('после края возвращает действительный центр без накопленного лишнего сдвига', () => {
    expect(clampAvatarCrop(800, 400, { centerX: 1, centerY: 1, zoom: 2 }))
      .toEqual({ centerX: 0.875, centerY: 0.75, zoom: 2 });
    expect(clampAvatarCrop(800, 400, { centerX: 3, centerY: -2, zoom: 2 }))
      .toEqual({ centerX: 0.875, centerY: 0.25, zoom: 2 });
  });

  it('сохраняет дробный центр для последовательных медленных перемещений', () => {
    const crop = { centerX: 0.4998, centerY: 0.5002, zoom: 4 };
    expect(clampAvatarCrop(600, 400, crop)).toEqual(crop);
  });

  it('для нечётных и очень маленьких размеров возвращает целые непустые координаты', () => {
    for (const [width, height] of [[1, 1], [3, 9], [101, 299], [4999, 5000]] as const) {
      for (const zoom of [1, 1.01, 1.5, 2.75, 4]) {
        for (const centerX of [0, 0.37, 1]) {
          for (const centerY of [0, 0.62, 1]) {
            const rect = getAvatarCropRect(width, height, { centerX, centerY, zoom });
            expect(rect.width).toBe(rect.height);
            expect(Number.isInteger(rect.left) && Number.isInteger(rect.top) && Number.isInteger(rect.width)).toBe(true);
            expect(rect.left).toBeGreaterThanOrEqual(0); expect(rect.top).toBeGreaterThanOrEqual(0);
            expect(rect.width).toBeGreaterThanOrEqual(1);
            expect(rect.left + rect.width).toBeLessThanOrEqual(width);
            expect(rect.top + rect.height).toBeLessThanOrEqual(height);
          }
        }
      }
    }
  });

  it('не принимает нечисловые координаты, чрезмерный масштаб и неправильные размеры', () => {
    for (const crop of [
      { centerX: NaN, centerY: 0.5, zoom: 1 }, { centerX: -0.1, centerY: 0.5, zoom: 1 },
      { centerX: 0.5, centerY: 1.1, zoom: 1 }, { centerX: 0.5, centerY: 0.5, zoom: Infinity },
      { centerX: 0.5, centerY: 0.5, zoom: 0.9 }, { centerX: 0.5, centerY: 0.5, zoom: 4.1 },
    ]) expect(() => getAvatarCropRect(400, 400, crop)).toThrow(RangeError);
    for (const width of [0, -1, 1.1, NaN, Infinity]) expect(() => getAvatarCropRect(width, 400, DEFAULT_AVATAR_CROP)).toThrow(RangeError);
  });
});
