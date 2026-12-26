import { describe, it, expect } from 'vitest';
import { placeAmongSiblings } from '../dev/wiki-order.js';
import { pageMoveSchema } from '../dev/wiki.js';

// Жучок №80: статью ставят между соседями и поднимают на уровень выше. Здесь —
// как пересчитывается порядок соседей; права и кольца проверяет интеграционный
// тест в test/wiki-move.test.ts — им нужна база.
describe('placeAmongSiblings', () => {
  it('пришедший из другой ветки встаёт перед названным соседом', () => {
    expect(placeAmongSiblings([10, 20, 30], 7, 20)).toEqual([10, 7, 20, 30]);
  });

  it('без соседа — в конец', () => {
    expect(placeAmongSiblings([10, 20], 7, null)).toEqual([10, 20, 7]);
  });

  it('перестановка внутри ветки: выше и ниже', () => {
    expect(placeAmongSiblings([10, 20, 30], 30, 10)).toEqual([30, 10, 20]);
    expect(placeAmongSiblings([10, 20, 30], 10, 30)).toEqual([20, 10, 30]);
    expect(placeAmongSiblings([10, 20, 30], 10, null)).toEqual([20, 30, 10]);
  });

  it('«перед собой» — остаться на месте', () => {
    expect(placeAmongSiblings([10, 20, 30], 20, 20)).toEqual([10, 20, 30]);
  });

  it('соседа нет среди детей этого родителя — не угадываем, а отказываем', () => {
    expect(placeAmongSiblings([10, 20], 7, 99)).toBeNull();
    expect(placeAmongSiblings([10, 20], 7, 7)).toBeNull();
  });

  it('пустая ветка принимает узел единственным', () => {
    expect(placeAmongSiblings([], 7, null)).toEqual([7]);
  });

  it('исходный список не меняется', () => {
    const before = [10, 20, 30];

    placeAmongSiblings(before, 30, 10);

    expect(before).toEqual([10, 20, 30]);
  });
});

describe('pageMoveSchema', () => {
  it('родитель обязателен явно: null — верхний уровень', () => {
    expect(pageMoveSchema.safeParse({ beforeId: 3 }).success).toBe(false);
    expect(pageMoveSchema.safeParse({ parentId: null }).success).toBe(true);
  });

  it('id — только положительные целые', () => {
    expect(pageMoveSchema.safeParse({ parentId: 0 }).success).toBe(false);
    expect(pageMoveSchema.safeParse({ parentId: 1, beforeId: 1.5 }).success).toBe(false);
  });
});
