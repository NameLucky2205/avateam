import { describe, expect, it } from 'vitest';
import { compactDayWithYear, dayWithYear, localDateInput } from './dev-dates';

describe('даты «Разработки» всегда с годом', () => {
  it('срок показывается с годом', () => {
    expect(dayWithYear(new Date(2026, 9, 16, 12).toISOString())).toMatch(/16 окт\.? 2026/);
  });

  it('календарный день «ГГГГ-ММ-ДД» не съезжает на предыдущий', () => {
    expect(dayWithYear('2026-01-01')).toMatch(/^1 янв\.? 2026/);
  });

  it('узкая подпись недели различает годы', () => {
    expect(compactDayWithYear('2025-12-29')).toBe('29.12.25');
    expect(compactDayWithYear('2026-01-05')).toBe('05.01.26');
  });

  it('пустое и мусорное значение дают пустую строку, а не «Invalid Date»', () => {
    expect(dayWithYear(null)).toBe('');
    expect(dayWithYear('не дата')).toBe('');
    expect(compactDayWithYear(undefined)).toBe('');
    expect(localDateInput('')).toBe('');
  });
});

describe('поле срока — по местному календарю', () => {
  it('срок в местную полночь не превращается в предыдущий день', () => {
    // Местная полночь 17-го: в UTC это 16-е при любом восточном поясе.
    const localMidnight = new Date(2026, 9, 17, 0, 30).toISOString();
    expect(localDateInput(localMidnight)).toBe('2026-10-17');
  });

  it('календарный день проходит как есть', () => {
    expect(localDateInput('2026-10-17')).toBe('2026-10-17');
  });

  it('#699: полный UTC ISO-момент раннего местного утра форматируется по местному дню, а не по UTC-дате', () => {
    const localEarlyMorning = new Date(2026, 11, 27, 0, 30);
    expect(dayWithYear(localEarlyMorning.toISOString())).toMatch(/^27 дек\.? 2026/);
  });
});
