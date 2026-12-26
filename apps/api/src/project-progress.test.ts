import { describe, expect, it } from 'vitest';
import { progressPercent } from './project-progress.js';

/** GitLab #29: «Прогресс, %» проекта — доля закрытых задач. */
describe('progressPercent', () => {
  it('закрыто из всех — целые проценты', () => {
    expect(progressPercent(3, 10)).toBe(30);
    expect(progressPercent(1, 3)).toBe(33);
    expect(progressPercent(2, 3)).toBe(67);
    expect(progressPercent(10, 10)).toBe(100);
    expect(progressPercent(0, 4)).toBe(0);
  });

  it('без задач — null (неизвестно), а не 0 %', () => {
    expect(progressPercent(0, 0)).toBeNull();
  });

  it('закрытых больше, чем всего (гонка счётчиков) — не больше 100 %', () => {
    expect(progressPercent(5, 4)).toBe(100);
  });
});
