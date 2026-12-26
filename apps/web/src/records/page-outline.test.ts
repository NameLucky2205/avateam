import { describe, expect, it } from 'vitest';
import { buildOutline } from './page-outline';

describe('содержание страницы по заголовкам (жучок №246)', () => {
  it('меньше двух заголовков — содержания нет', () => {
    expect(buildOutline([])).toEqual([]);
    expect(buildOutline([{ level: 1, text: 'Один', pos: 3 }])).toEqual([]);
  });

  it('отступ считается от самого крупного заголовка страницы', () => {
    const out = buildOutline([
      { level: 2, text: 'Установка', pos: 1 },
      { level: 3, text: 'Windows', pos: 20 },
      { level: 2, text: 'Настройка', pos: 40 },
    ]);
    expect(out).toEqual([
      { text: 'Установка', pos: 1, indent: 0 },
      { text: 'Windows', pos: 20, indent: 1 },
      { text: 'Настройка', pos: 40, indent: 0 },
    ]);
  });

  it('пустые заголовки пропускаются, длинные обрезаются', () => {
    const long = 'Очень '.repeat(40);
    const out = buildOutline([
      { level: 1, text: '   ', pos: 1 },
      { level: 1, text: 'Первый', pos: 5 },
      { level: 2, text: long, pos: 9 },
    ]);
    expect(out.map((i) => i.pos)).toEqual([5, 9]);
    expect(out[1]!.text.length).toBeLessThanOrEqual(81);
    expect(out[1]!.text.endsWith('…')).toBe(true);
  });
});
