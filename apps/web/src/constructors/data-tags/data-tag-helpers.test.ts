import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  formatDataTagDateValue,
  normalizeDataTagDateTimeValue,
  toDataTagDateInput,
  toDataTagDateTimeInput,
} from './data-tag-helpers';

describe('data-tag-helpers (#741): date и datetime в Asia/Yakutsk (+09:00)', () => {
  const savedTz = process.env.TZ;
  beforeAll(() => { process.env.TZ = 'Asia/Yakutsk'; });
  afterAll(() => {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  });

  it('toDataTagDateTimeInput переводит ISO со временем в локальное YYYY-MM-DDTHH:mm', () => {
    expect(toDataTagDateTimeInput('2026-12-27T14:30:00+09:00')).toBe('2026-12-27T14:30');
    expect(toDataTagDateTimeInput('2026-12-27T05:30:00.000Z')).toBe('2026-12-27T14:30');
    expect(toDataTagDateTimeInput('2026-12-27T14:30')).toBe('2026-12-27T14:30');
    // Устаревшая дата без времени получает 00:00 без сдвига часового пояса.
    expect(toDataTagDateTimeInput('2026-12-27')).toBe('2026-12-27T00:00');
    expect(toDataTagDateTimeInput('')).toBe('');
    expect(toDataTagDateTimeInput('invalid')).toBe('');
  });

  it('toDataTagDateInput не сдвигает голую дату и форматирует ISO в YYYY-MM-DD', () => {
    expect(toDataTagDateInput('2026-12-27')).toBe('2026-12-27');
    expect(toDataTagDateInput('2026-12-27T14:30:00+09:00')).toBe('2026-12-27');
    expect(toDataTagDateInput(null)).toBe('');
  });

  it('normalizeDataTagDateTimeValue конвертирует локальный ввод в ISO UTC, а нетронутый ISO с поясом сохраняет', () => {
    expect(normalizeDataTagDateTimeValue('2026-12-28T14:30')).toBe('2026-12-28T05:30:00.000Z');
    expect(normalizeDataTagDateTimeValue('2026-12-27T14:30:00+09:00')).toBe('2026-12-27T14:30:00+09:00');
    expect(normalizeDataTagDateTimeValue('')).toBeUndefined();
    expect(normalizeDataTagDateTimeValue(undefined)).toBeUndefined();
    expect(normalizeDataTagDateTimeValue('0002-12-28T14:30')).toBeNull();
    expect(normalizeDataTagDateTimeValue('2026-02-30T14:30')).toBeNull();
    expect(normalizeDataTagDateTimeValue('not-a-date')).toBeNull();
  });

  it('formatDataTagDateValue показывает время для datetime и только дату для date', () => {
    expect(formatDataTagDateValue('date', '2026-12-27', 'ru-RU')).toBe('27.12.2026');
    expect(formatDataTagDateValue('datetime', '2026-12-27T14:30:00+09:00', 'ru-RU')).toBe('27.12.2026, 14:30');
    expect(formatDataTagDateValue('datetime', '2026-12-27T05:30:00.000Z', 'ru-RU')).toBe('27.12.2026, 14:30');
    expect(formatDataTagDateValue('datetime', '2026-12-27', 'ru-RU')).toBe('27.12.2026');
    expect(formatDataTagDateValue('datetime', '', 'ru-RU')).toBe('—');
  });
});
