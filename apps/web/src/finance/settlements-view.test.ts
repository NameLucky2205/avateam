import { describe, expect, it } from 'vitest';
import { ageColumn, dayLabel, dueHint, groupTitle, oldShare, weekLabel } from './settlements-view';

describe('debts and calendar labels', () => {
  it('names groups by side: a supplier on our side of debts is an advance we gave', () => {
    expect(groupTitle('receivable', 'customers')).toBe('Покупатели');
    expect(groupTitle('receivable', 'suppliers')).toBe('Авансы поставщикам');
    expect(groupTitle('payable', 'customers')).toBe('Авансы покупателей');
  });
  it('formats days, weeks and due dates', () => {
    expect(dayLabel('2026-10-29')).toBe('29.10.2026');
    expect(weekLabel('2026-10-29', '2026-11-01')).toBe('29.10 – 01.11');
    expect(weekLabel('2026-12-28', '2027-01-03')).toBe('28.12.2026 – 03.01.2027');
    expect([dueHint(28), dueHint(0), dueHint(-5)]).toEqual(['просрочен 28 дн.', 'сегодня', 'через 5 дн.']);
  });
  it('puts days into the same age columns as the server', () => {
    expect([1, 30, 31, 90, 91, 365, 366].map(ageColumn)).toEqual([0, 0, 1, 1, 2, 2, 3]);
  });
  it('shows the share older than a year', () => {
    expect(oldShare([10, 0, 0, 30], 40)).toBe(75);
    expect(oldShare([0, 0, 0, 0], 0)).toBe(0);
  });
});
