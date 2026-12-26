import { describe, expect, it } from 'vitest';
import { dateFieldDay, dateRangeProblem, formatDateFieldDay, normalizeDateFieldValue } from './date-fields';

const CONTRACT = [
  { key: 'start', name: 'Начало', type: 'date' },
  { key: 'end', name: 'Окончание', type: 'date' },
];

describe('поля-даты записи (GitLab #100, #101)', () => {
  it('ДД.ММ.ГГГГ — так дата показана в карточке — приводится к YYYY-MM-DD', () => {
    expect(normalizeDateFieldValue('20.10.2026')).toBe('2026-10-20');
    expect(normalizeDateFieldValue(' 1.2.2027 ')).toBe('2027-02-01');
  });

  it('несуществующий день и чужие форматы не «исправляются» — их отвергнет проверка типа', () => {
    expect(normalizeDateFieldValue('31.02.2026')).toBe('31.02.2026');
    expect(normalizeDateFieldValue('2026-10-20')).toBe('2026-10-20');
    expect(normalizeDateFieldValue(42)).toBe(42);
  });

  it('день значения: день без времени, ДД.ММ.ГГГГ и прежний «полдень UTC» дают один и тот же день', () => {
    expect(dateFieldDay('2026-12-31')).toBe('2026-12-31');
    expect(dateFieldDay('31.12.2026')).toBe('2026-12-31');
    expect(dateFieldDay('2026-12-31T12:00:00.000Z')).toBe('2026-12-31');
    expect(dateFieldDay('2026-02-30')).toBeNull();
    expect(dateFieldDay('скоро')).toBeNull();
  });

  it('показ дня — ДД.ММ.ГГГГ без времени и без сдвига пояса', () => {
    expect(formatDateFieldDay('2026-10-10')).toBe('10.10.2026');
    expect(formatDateFieldDay('2026-12-31T12:00:00.000Z')).toBe('31.12.2026');
    expect(formatDateFieldDay(null)).toBeNull();
  });

  it('Окончание раньше Начала — ошибка у поля «Окончание»', () => {
    const problem = dateRangeProblem(CONTRACT, { start: '2026-10-20', end: '2026-10-10' });
    expect(problem?.key).toBe('end');
    expect(problem?.message).toBe('«Окончание» (10.10.2026) не может быть раньше, чем «Начало» (20.10.2026)');
  });

  it('ввод в разных форматах сравнивается как дни', () => {
    expect(dateRangeProblem(CONTRACT, { start: '20.10.2026', end: '2026-10-10' })?.key).toBe('end');
    expect(dateRangeProblem(CONTRACT, { start: '2026-10-20', end: '20.10.2026' })).toBeNull();
  });

  it('пустой конец или начало, а также тип без пары полей — не ошибка', () => {
    expect(dateRangeProblem(CONTRACT, { start: '2026-10-20' })).toBeNull();
    expect(dateRangeProblem(CONTRACT, { start: '', end: '2026-10-10' })).toBeNull();
    expect(dateRangeProblem([{ key: 'end', type: 'date' }], { start: '2026-10-20', end: '2026-10-10' })).toBeNull();
    expect(dateRangeProblem([{ key: 'start', type: 'string' }, { key: 'end', type: 'date' }],
      { start: '2026-10-20', end: '2026-10-10' })).toBeNull();
  });
});
