import { describe, expect, it } from 'vitest';
import { formatRecordCellValue } from './cell-date-format';

describe('formatRecordCellValue (#214)', () => {
  it('форматирует поля типа date из ISO и YYYY-MM-DD в DD.MM.YYYY', () => {
    expect(formatRecordCellValue('2026-12-31T12:00:00.000Z', 'date')).toBe('31.12.2026');
    expect(formatRecordCellValue('2026-10-20', 'date')).toBe('20.10.2026');
    expect(formatRecordCellValue('2026-09-30T00:00:00.000Z', 'date')).toBe('30.09.2026');
    expect(formatRecordCellValue('2026-01-05T15:45:00', 'date')).toBe('05.01.2026');
  });

  it('форматирует поля типа datetime: с временем для ненулевого времени и без времени для даты/полуночи', () => {
    expect(formatRecordCellValue('2026-10-20', 'datetime')).toBe('20.10.2026');
    expect(formatRecordCellValue('2026-10-20T00:00:00.000Z', 'datetime')).toBe('20.10.2026');
    expect(formatRecordCellValue('2026-10-20T00:00:00', 'datetime')).toBe('20.10.2026');
    expect(formatRecordCellValue('2026-10-20T14:35:00', 'datetime')).toBe('20.10.2026, 14:35');

    const withTz = formatRecordCellValue('2026-12-31T12:30:00.000Z', 'datetime');
    expect(withTz).toMatch(/^\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}$/);
    expect(withTz).not.toContain('T');
    expect(withTz).not.toContain('Z');
  });

  it('не искажает не-даты, некорректные даты и обычные текстовые поля', () => {
    expect(formatRecordCellValue('бессрочный', 'date')).toBe('бессрочный');
    expect(formatRecordCellValue('2026', 'date')).toBe('2026');
    expect(formatRecordCellValue('2026-02-30', 'date')).toBe('2026-02-30');
    expect(formatRecordCellValue('31.12.2026', 'date')).toBe('31.12.2026');
    expect(formatRecordCellValue('2026-10-20', 'string')).toBe('2026-10-20');
    expect(formatRecordCellValue('Договор №42', 'text')).toBe('Договор №42');
    expect(formatRecordCellValue(['А', 'Б'], 'tags')).toBe('А, Б');
    expect(formatRecordCellValue(null, 'date')).toBe('');
    expect(formatRecordCellValue('', 'date')).toBe('');
  });
});
