import { describe, expect, it } from 'vitest';
import { FIX_PER_VERSION, NEW_PER_VERSION, compareVersions, planRelease } from './versioning.js';

// Решение владельца 22.11.2026: номер версии меняется не на каждой выкладке, а
// когда накопилось 5 новинок или 15 исправлений. Тематические версии (выпуски
// GitLab 0.1.0, 0.2.0…) поднимают вручную в package.json — по порогу растёт патч.
describe('когда выходит новая версия', () => {
  const base = { base: '0.0.4', issued: ['0.0.4'] };

  it('пороги — 5 новинок или 15 исправлений', () => {
    expect(NEW_PER_VERSION).toBe(5);
    expect(FIX_PER_VERSION).toBe(15);
  });

  it('мало накопилось — выкладка остаётся обновлением текущей версии', () => {
    expect(planRelease({ ...base, pending: { new: 4, fix: 14 } })).toBeNull();
    expect(planRelease({ ...base, pending: { new: 0, fix: 0 } })).toBeNull();
  });

  it('5 новинок или 15 исправлений — следующий патч', () => {
    expect(planRelease({ ...base, pending: { new: 5, fix: 0 } })).toBe('0.0.5');
    expect(planRelease({ ...base, pending: { new: 0, fix: 15 } })).toBe('0.0.5');
    expect(planRelease({ base: '0.0.4', issued: ['0.0.4', '0.0.5', '0.0.6'], pending: { new: 7, fix: 1 } })).toBe('0.0.7');
  });

  it('тему подняли в package.json — выходит именно она, даже без порога', () => {
    expect(planRelease({ base: '0.1.0', issued: ['0.0.4', '0.0.9'], pending: { new: 1, fix: 0 } })).toBe('0.1.0');
    expect(planRelease({ base: '0.1.0', issued: ['0.0.4', '0.0.9'], pending: { new: 0, fix: 0 } })).toBe('0.1.0');
  });

  it('после темы патчи считаются от неё', () => {
    expect(planRelease({ base: '0.1.0', issued: ['0.0.9', '0.1.0'], pending: { new: 5, fix: 0 } })).toBe('0.1.1');
    expect(planRelease({ base: '0.1.0', issued: ['0.1.0', '0.1.1'], pending: { new: 0, fix: 20 } })).toBe('0.1.2');
  });

  it('номер в package.json ниже выпущенного — не откатываемся назад', () => {
    expect(planRelease({ base: '0.0.4', issued: ['0.0.4', '0.1.0'], pending: { new: 5, fix: 0 } })).toBe('0.1.1');
  });

  it('сравнение версий — по числам, а не по строкам', () => {
    expect(compareVersions('0.0.10', '0.0.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', '0.0.99')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });
});
