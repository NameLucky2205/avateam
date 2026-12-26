import { describe, expect, it } from 'vitest';
import { RAIL_WIDTH_DEFAULT, RAIL_WIDTH_MAX, RAIL_WIDTH_MIN, clampRailWidth, parseRailWidth } from './rail-width';

describe('ширина левой панели', () => {
  it('по умолчанию вмещает «Входящие» с двумя счётчиками', () => {
    expect(RAIL_WIDTH_DEFAULT).toBeGreaterThanOrEqual(240);
  });

  it('не уже минимума и не шире максимума', () => {
    expect(clampRailWidth(50)).toBe(RAIL_WIDTH_MIN);
    expect(clampRailWidth(5000)).toBe(RAIL_WIDTH_MAX);
    expect(clampRailWidth(300.6)).toBe(301);
  });

  it('сохранённое значение читается, мусор даёт ширину по умолчанию', () => {
    expect(parseRailWidth('320')).toBe(320);
    expect(parseRailWidth('9999')).toBe(RAIL_WIDTH_MAX);
    expect(parseRailWidth(null)).toBe(RAIL_WIDTH_DEFAULT);
    expect(parseRailWidth('abc')).toBe(RAIL_WIDTH_DEFAULT);
    expect(parseRailWidth('')).toBe(RAIL_WIDTH_DEFAULT);
  });
});
