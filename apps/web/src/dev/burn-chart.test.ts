import { describe, expect, it } from 'vitest';
import { burnDomain, burnPath, idealPath, type BurnInput } from './burn-chart';

const SIZE = { width: 100, height: 50 };

const donePath = (input: BurnInput, size: typeof SIZE) => burnPath(input, size, 'done');

function sprint(burn: BurnInput['burn'], over: Partial<BurnInput> = {}): BurnInput {
  return { burn, totalPoints: 10, startsOn: '2026-10-01', endsOn: '2026-10-11', ...over };
}

describe('сгорание спринта: ось X — дни спринта', () => {
  it('остаток падает к нулю, повторное открытие задачи увеличивает остаток', () => {
    const input = sprint([
      { date: '2026-10-01', done: 0 },
      { date: '2026-10-06', done: 6 },
      { date: '2026-10-07', done: 4 },
      { date: '2026-10-11', done: 10 },
    ]);
    expect(burnPath(input, SIZE, 'remaining')).toBe('M0.0,0.0 L50.0,30.0 L60.0,20.0 L100.0,50.0');
    expect(idealPath(input, SIZE, 'remaining')).toBe('M0,0 L100,50');
  });

  it('сгорают все очки даже при сумме меньше единицы', () => {
    const input = sprint([{ date: '2026-10-11', done: 0.5 }], { totalPoints: 0.5 });
    expect(burnPath(input, SIZE, 'remaining')).toBe('M100.0,50.0');
    expect(burnPath(input, SIZE, 'done')).toBe('M100.0,0.0');
  });

  it('середина спринта не растягивается до правого края', () => {
    // Спринт 1–11 октября, сегодня 6-е: точки только по 6-е включительно.
    const path = donePath(sprint([
      { date: '2026-10-01', done: 0 },
      { date: '2026-10-06', done: 5 },
    ]), SIZE);
    expect(path).toBe('M0.0,50.0 L50.0,25.0');
  });

  it('последний день спринта встаёт на правый край', () => {
    const path = donePath(sprint([
      { date: '2026-10-01', done: 0 },
      { date: '2026-10-11', done: 10 },
    ]), SIZE);
    expect(path).toBe('M0.0,50.0 L100.0,0.0');
  });

  it('у доски без дат масштаб — от первой до последней точки', () => {
    const input = sprint([
      { date: '2026-10-03', done: 1 },
      { date: '2026-10-05', done: 2 },
    ], { startsOn: null, endsOn: null });
    expect(burnDomain(input)).toEqual({ from: '2026-10-03', to: '2026-10-05' });
    expect(donePath(input, SIZE)).toBe('M0.0,45.0 L100.0,40.0');
  });

  it('идеальная линия есть только у спринта с обеими датами', () => {
    expect(idealPath(sprint([]), SIZE)).toBe('M0,50 L100,0');
    expect(idealPath(sprint([], { endsOn: null }), SIZE)).toBe('');
  });

  it('точка за пределами спринта прижимается к краю, а не улетает за график', () => {
    const path = donePath(sprint([
      { date: '2026-09-28', done: 0 },
      { date: '2026-10-15', done: 20 },
    ]), SIZE);
    expect(path).toBe('M0.0,50.0 L100.0,0.0');
  });

  it('перевёрнутые даты спринта не рисуют ничего', () => {
    const input = sprint([{ date: '2026-10-05', done: 1 }], { startsOn: '2026-10-10', endsOn: '2026-10-01' });
    expect(burnDomain(input)).toBeNull();
    expect(donePath(input, SIZE)).toBe('');
    expect(idealPath(input, SIZE)).toBe('');
  });
});
