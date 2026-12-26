import { describe, expect, it } from 'vitest';
import { createLatestGuard } from './latest';

describe('отсечение устаревших ответов', () => {
  it('ответ первого запроса не применяется, если начался второй', () => {
    const guard = createLatestGuard();
    const a = guard.begin();
    const b = guard.begin();
    expect(guard.isCurrent(a)).toBe(false);
    expect(guard.isCurrent(b)).toBe(true);
  });

  it('фоновая перечитка не отменяет загрузку в полёте', () => {
    const guard = createLatestGuard();
    const load = guard.begin();
    const poll = guard.peek();
    expect(guard.isCurrent(load)).toBe(true);
    expect(guard.isCurrent(poll)).toBe(true);
  });

  it('фоновая перечитка устаревает, если после неё началась новая загрузка', () => {
    const guard = createLatestGuard();
    const poll = guard.peek();
    guard.begin();
    expect(guard.isCurrent(poll)).toBe(false);
  });

  it('invalidate отменяет всё, что в полёте', () => {
    const guard = createLatestGuard();
    const a = guard.begin();
    guard.invalidate();
    expect(guard.isCurrent(a)).toBe(false);
  });

  it('у каждого экземпляра свой счётчик', () => {
    const one = createLatestGuard();
    const two = createLatestGuard();
    const a = one.begin();
    two.begin();
    two.begin();
    expect(one.isCurrent(a)).toBe(true);
  });
});
