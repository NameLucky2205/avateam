import { describe, expect, it } from 'vitest';
import { dateLabel, money } from './format';

describe('workflow accounting and dates', () => {
  it('distinguishes missing accounting evidence from a confirmed zero', () => {
    expect(money(null)).toBe('Нет данных');
    expect(money(0)).not.toBe('Нет данных');
    expect(money(Number.NaN)).toBe('Нет данных');
  });
  it('keeps a contractual calendar date stable across timezones', () => {
    expect(dateLabel('2026-10-08', 'Pacific/Honolulu')).toBe(dateLabel('2026-10-08', 'Asia/Yakutsk'));
  });
  it('shows event timestamps in the chosen user timezone', () => {
    expect(dateLabel('2026-10-08T00:00:00Z', 'Asia/Yakutsk')).toContain('09:00');
  });
});
