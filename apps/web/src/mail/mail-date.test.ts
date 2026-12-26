import { describe, expect, it } from 'vitest';
import { formatMailDate, formatMailMoment } from './mail-types';

// Аудит почты 16.10.2026, M9: письма этого года показывались «3 апр» — без года.
// Правило продукта: дата всегда с годом, без года — только время сегодняшнего.
describe('даты почты', () => {
  const now = new Date(2026, 9, 16, 15, 0);

  it('сегодня — только время', () => {
    expect(formatMailDate(new Date(2026, 9, 16, 9, 5).toISOString(), now)).toBe('09:05');
  });

  it('этот год — с годом', () => {
    expect(formatMailDate(new Date(2026, 3, 3, 12, 0).toISOString(), now)).toBe('3 апр 2026');
  });

  it('прошлый год — с годом', () => {
    expect(formatMailDate(new Date(2025, 11, 31, 23, 0).toISOString(), now)).toBe('31 дек 2025');
  });

  it('момент синхронизации: сегодня — «сегодня в …», иначе полная дата с годом', () => {
    expect(formatMailMoment(new Date(2026, 9, 16, 14, 5).toISOString(), now)).toBe('сегодня в 14:05');
    expect(formatMailMoment(new Date(2026, 8, 21, 14, 5).toISOString(), now)).toBe('21.09.2026, 14:05');
  });
});
