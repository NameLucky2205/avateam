import { describe, expect, it } from 'vitest';
import { assertSprintNotEmptied, assertSprintReady, normalizeCapacity, sprintMissing } from './sprint-plan.js';

const full = { startsOn: '2026-12-07', endsOn: '2026-12-18', goal: 'Выпустить', capacity: 40 };

describe('правило запуска спринта (#391)', () => {
  it('называет, чего не хватает', () => {
    expect(sprintMissing(full)).toEqual([]);
    expect(sprintMissing({ ...full, endsOn: null })).toEqual(['dates']);
    expect(sprintMissing({ startsOn: null, endsOn: null, goal: ' ', capacity: null })).toEqual(['dates', 'goal', 'capacity']);
    expect(() => assertSprintReady(full)).not.toThrow();
    expect(() => assertSprintReady({ ...full, capacity: null })).toThrow('Чтобы запустить спринт, заполните: ёмкость в очках');
  });

  it('идущий неполный можно править, заполненное стереть нельзя', () => {
    const old = { ...full, goal: '', capacity: null };
    expect(() => assertSprintNotEmptied(old, old)).not.toThrow();
    expect(() => assertSprintNotEmptied(old, { ...old, goal: 'Цель' })).not.toThrow();
    expect(() => assertSprintNotEmptied(old, { ...old, startsOn: null })).toThrow('У идущего спринта нельзя стереть: даты начала и окончания');
  });

  it('ёмкость — больше нуля', () => {
    expect(normalizeCapacity(undefined)).toBeNull();
    expect(normalizeCapacity(12.5)).toBe(12.5);
    for (const bad of [0, -1, Number.NaN, 10_001]) expect(() => normalizeCapacity(bad)).toThrow();
  });
});
