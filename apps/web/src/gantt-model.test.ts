import { describe, it, expect } from 'vitest';
import { nestByParent, placeBar } from './gantt-model';

/** Жучок №156: подзадача не под родителем; срок 01.01.2020 пропадал со шкалы без пометки. */
describe('Гант: подзадачи под родителем', () => {
  const ids = (rows: ReturnType<typeof nestByParent>) => rows.map((r) => `${r.row.id}:${r.depth}`);

  it('подзадача — сразу под родителем, с отступом; порядок внутри уровня — серверный', () => {
    const rows = [{ id: 3, parentId: 1 }, { id: 1 }, { id: 2 }, { id: 4, parentId: 1 }, { id: 5, parentId: 3 }];
    expect(ids(nestByParent(rows))).toEqual(['1:0', '3:1', '5:2', '4:1', '2:0']);
  });
  it('родителя нет среди строк — подзадача на верхнем уровне, а не пропадает', () => {
    expect(ids(nestByParent([{ id: 7, parentId: 99 }, { id: 8 }]))).toEqual(['7:0', '8:0']);
  });
  it('цикл в данных не зацикливает и не теряет строки', () => {
    expect(ids(nestByParent([{ id: 1, parentId: 2 }, { id: 2, parentId: 1 }]))).toEqual(['1:0', '2:1']);
  });
});

describe('Гант: полоса относительно шкалы', () => {
  it('внутри окна — как есть', () => {
    expect(placeBar(2, 4, 30)).toEqual({ kind: 'inside', offsetDays: 2, lengthDays: 3, clippedStart: false, clippedEnd: false });
  });
  it('целиком раньше шкалы — пометка «раньше», а не пустая строка', () => {
    expect(placeBar(-2400, -2400, 120)).toEqual({ kind: 'before' });
  });
  it('целиком позже шкалы — пометка «позже»', () => {
    expect(placeBar(130, 140, 120)).toEqual({ kind: 'after' });
  });
  it('задевает край — обрезаем по краю и помним, что обрезано', () => {
    expect(placeBar(-5, 3, 120)).toEqual({ kind: 'inside', offsetDays: 0, lengthDays: 4, clippedStart: true, clippedEnd: false });
    expect(placeBar(118, 125, 120)).toEqual({ kind: 'inside', offsetDays: 118, lengthDays: 2, clippedStart: false, clippedEnd: true });
  });
});
