import { describe, expect, it } from 'vitest';
import {
  estimatePickerOptions,
  estimateScaleOf,
  estimateTooltip,
  FIBONACCI_VALUES,
  formatEstimate,
  parseEstimate,
  TSHIRT_POINTS,
} from './estimate-scale';

describe('estimate-scale (GitLab #156)', () => {
  it('estimateScaleOf нормализует значения и подставляет number по умолчанию', () => {
    expect(estimateScaleOf('fibonacci')).toBe('fibonacci');
    expect(estimateScaleOf('tshirt')).toBe('tshirt');
    expect(estimateScaleOf('number')).toBe('number');
    expect(estimateScaleOf(null)).toBe('number');
    expect(estimateScaleOf(undefined)).toBe('number');
    expect(estimateScaleOf('unknown')).toBe('number');
  });

  it('formatEstimate переводит числа в XS–XL для шкалы tshirt и сохраняет числа для остальных', () => {
    expect(formatEstimate(1, 'tshirt')).toBe('XS');
    expect(formatEstimate(2, 'tshirt')).toBe('S');
    expect(formatEstimate(3, 'tshirt')).toBe('M');
    expect(formatEstimate(5, 'tshirt')).toBe('L');
    expect(formatEstimate(8, 'tshirt')).toBe('XL');
    // Нестандартное значение (от другой шкалы) не теряется
    expect(formatEstimate(13, 'tshirt')).toBe('13');
    expect(formatEstimate(null, 'tshirt')).toBe('');

    expect(formatEstimate(3, 'number')).toBe('3');
    expect(formatEstimate(8, 'fibonacci')).toBe('8');
    expect(formatEstimate(null, 'number')).toBe('');
  });

  it('parseEstimate разбирает XS–XL, Фибоначчи и свободные числа', () => {
    // T-shirt
    expect(parseEstimate('XS', 'tshirt')).toBe(TSHIRT_POINTS.XS);
    expect(parseEstimate('m', 'tshirt')).toBe(3);
    expect(parseEstimate(' xl ', 'tshirt')).toBe(8);
    expect(parseEstimate('5', 'tshirt')).toBe(5);
    expect(parseEstimate('', 'tshirt')).toBeNull();
    expect(parseEstimate('XXL', 'tshirt')).toBe('invalid');
    expect(parseEstimate('4', 'tshirt')).toBe('invalid');

    // Fibonacci
    expect(parseEstimate('1', 'fibonacci')).toBe(1);
    expect(parseEstimate('13', 'fibonacci')).toBe(13);
    expect(parseEstimate('21', 'fibonacci')).toBe(21);
    expect(parseEstimate('', 'fibonacci')).toBeNull();
    expect(parseEstimate('4', 'fibonacci')).toBe('invalid');
    expect(parseEstimate('-5', 'fibonacci')).toBe('invalid');

    // Number
    expect(parseEstimate('3.5', 'number')).toBe(3.5);
    expect(parseEstimate('2,5', 'number')).toBe(2.5);
    expect(parseEstimate('0', 'number')).toBe(0);
    expect(parseEstimate('', 'number')).toBeNull();
    expect(parseEstimate('-1', 'number')).toBe('invalid');
    expect(parseEstimate('abc', 'number')).toBe('invalid');
  });

  it('estimatePickerOptions возвращает нужный ряд вариантов для каждой шкалы', () => {
    expect(estimatePickerOptions('number')).toEqual([]);
    expect(estimatePickerOptions('fibonacci').map((o) => o.points)).toEqual([...FIBONACCI_VALUES]);
    expect(estimatePickerOptions('tshirt')).toEqual([
      { label: 'XS', points: 1 },
      { label: 'S', points: 2 },
      { label: 'M', points: 3 },
      { label: 'L', points: 5 },
      { label: 'XL', points: 8 },
    ]);
  });

  it('estimateTooltip показывает букву и очки для tshirt', () => {
    expect(estimateTooltip(3, 'tshirt')).toBe('Оценка: M (3 оч.)');
    expect(estimateTooltip(3, 'number')).toBe('Оценка: 3 оч.');
    expect(estimateTooltip(null, 'tshirt')).toBe('Оценка не задана');
  });
});
