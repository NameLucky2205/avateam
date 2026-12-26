// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { RecordLocation } from '../api';
import { boardFromHash, orderedPlacements, pickPlacement, placementTitle } from './record-placement';

/**
 * Какое размещение показывает карточка. Жучок №79 (задача №60672,
 * 16.10.2026): открытая с доски «Релиз версии X.X.X» карточка показывала
 * первичную доску «Релиз версии 3.3.0 - Dogma».
 */
const loc = (boardId: number, over: Partial<RecordLocation> = {}): RecordLocation => ({
  boardId, boardName: `Доска ${boardId}`, columnId: boardId * 10, columnName: 'В работе',
  isPrimary: false, projectName: null, ...over,
});
const dogma = loc(104, { boardName: 'Релиз версии 3.3.0 - Dogma', isPrimary: true, projectName: 'Dogma' });
const xxx = loc(120, { boardName: 'Релиз версии X.X.X', columnName: 'Бэклог' });

afterEach(() => { history.replaceState(null, '', '/'); });

describe('выбор размещения', () => {
  it('открыли с доски, где задача лежит, — показываем эту доску', () => {
    const p = pickPlacement([dogma, xxx], 120);
    expect(p.current).toBe(xxx);
    expect(p.others).toEqual([dogma]);
  });

  it('без доски в адресе — первичное размещение', () => {
    const p = pickPlacement([xxx, dogma], null);
    expect(p.current).toBe(dogma);
    expect(p.others).toEqual([xxx]);
  });

  it('открытая доска чужая для задачи — первичное', () => {
    expect(pickPlacement([dogma, xxx], 999).current).toBe(dogma);
  });

  it('первичного нет — первое по порядку сервера', () => {
    const a = loc(1); const b = loc(2);
    expect(pickPlacement([a, b], null)).toEqual({ current: a, others: [b] });
  });

  it('задача не на доске — пусто', () => {
    expect(pickPlacement([], 120)).toEqual({ current: null, others: [] });
  });
});

describe('подписи', () => {
  it('строка размещения: проект › доска › колонка, пустое пропускаем', () => {
    expect(placementTitle(dogma)).toBe('Dogma › Релиз версии 3.3.0 - Dogma › В работе');
    expect(placementTitle(loc(5, { columnName: null }))).toBe('Доска 5');
  });
});

describe('доска из адреса', () => {
  it('читает board из hash', () => {
    history.replaceState(null, '', '/#view=dev&board=120&rec=7');
    expect(boardFromHash()).toBe(120);
  });

  it('без доски или с мусором — null', () => {
    history.replaceState(null, '', '/#view=dev');
    expect(boardFromHash()).toBeNull();
    history.replaceState(null, '', '/#view=dev&board=abc');
    expect(boardFromHash()).toBeNull();
  });
});

describe('список всех размещений (GitLab #337)', () => {
  it('главное размещение идёт первым, остальные — в порядке сервера', () => {
    const third = loc(130);
    expect(orderedPlacements([xxx, third, dogma])).toEqual([dogma, xxx, third]);
  });
  it('не переставляет исходный список и переживает задачу без досок', () => {
    const source = [xxx, dogma];
    orderedPlacements(source);
    expect(source).toEqual([xxx, dogma]);
    expect(orderedPlacements([])).toEqual([]);
  });
});
