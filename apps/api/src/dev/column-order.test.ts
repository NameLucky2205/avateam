import { describe, expect, test } from 'vitest';
import { checkedColumnOrder } from './boards.js';

/**
 * Перестановка колонок правит общий для команды маршрут работы, и ошибка здесь
 * тихая: колонка, не попавшая в список, осталась бы с прежней позицией — то
 * есть в случайном месте доски.
 */
describe('порядок колонок доски', () => {
  test('перечисленный целиком порядок принимается как есть', () => {
    expect(checkedColumnOrder([1, 2, 3], [3, 1, 2])).toEqual([3, 1, 2]);
  });

  test('колонка чужой доски отвергается — фронт показывает не ту доску', () => {
    expect(() => checkedColumnOrder([1, 2], [1, 2, 99])).toThrow(/нет на этой доске/i);
  });

  test('неполный список отвергается: пропущенная колонка уехала бы наугад', () => {
    expect(() => checkedColumnOrder([1, 2, 3], [2, 1])).toThrow(/не все колонки/i);
  });

  test('дубль в списке отвергается', () => {
    expect(() => checkedColumnOrder([1, 2], [1, 1, 2])).toThrow(/дважды/i);
  });

  test('отказ отдаётся как 400, а не как поломка сервера', () => {
    try {
      checkedColumnOrder([1, 2], [1]);
      expect.unreachable('должно было упасть');
    } catch (e) {
      expect((e as { status?: number }).status).toBe(400);
    }
  });
});
