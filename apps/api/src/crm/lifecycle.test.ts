import { describe, expect, it } from 'vitest';
import { contractDates, contractLifecycleTarget, renewalWindow } from './lifecycle.js';
describe('срок договора и продление (#60753)', () => {
  it('берёт последнюю дату окончания, сохраняя существующее правило ERP', () => {
    expect(contractDates({ end: '2026-04-01' }, '2027-01-01T14:59:00Z', null, 'Asia/Yakutsk').end).toBe('2027-01-01');
  });
  it('сравнивает срок на границе суток в поясе компании и сохраняет старый формат даты', () => {
    const data = { start: '2026-01-01', end: '2027-01-02T12:00:00.000Z' };
    const due = new Date('2027-01-01T15:00:00Z');
    const dates = contractDates(data, due, null, 'Asia/Yakutsk');
    expect(dates).toEqual({ start: '2026-01-01', end: '2027-01-02', review: null });
    expect(contractLifecycleTarget('signed', dates, '2027-01-02')).toBe('active');
    expect(contractDates(data, due.toISOString(), null, 'Europe/Moscow').review).toBe('conflict');
    expect(contractDates({ end: '2027-01-02T00:00:00+09:00' }, due, null, 'Asia/Yakutsk').review).toBeNull();
  });
  it.each([
    [{ end: '2027-01-01' }, '2027-01-02T00:00:00Z', 'conflict'],
    [{ end: '2026-02-29' }, '2027-01-02T00:00:00Z', 'invalid'],
    [{ end: '2027-01-01' }, '2027-02-30T00:00:00Z', 'invalid'],
    [{ start: '2026-02-31', end: '2027-01-01' }, null, 'invalid'],
    [{ start: '2027-01-02', end: '2027-01-01' }, null, 'reversed'],
  ] as const)('оставляет спорный период %j на ручную проверку', (data, due, review) => {
    const dates = contractDates(data, due, '2026-01-01T00:00:00Z', 'UTC');
    expect(dates.review).toBe(review);
    expect(contractLifecycleTarget('active', dates, '2027-02-01')).toBeNull();
    expect(contractLifecycleTarget('expired', dates, '2026-07-01')).toBeNull();
    expect(contractLifecycleTarget('signed', dates, '2026-07-01')).toBeNull();
  });
  it('допускает единственный срок и однодневный договор', () => {
    const dates = contractDates({ start: '2028-02-29', end: '' }, '2028-02-29T01:00:00Z', null, 'UTC');
    expect(dates.review).toBeNull();
    expect(contractLifecycleTarget('signed', dates, '2028-02-29')).toBe('active');
    expect(contractLifecycleTarget('active', dates, '2028-03-01')).toBe('expired');
  });
  it('закрывает истёкший договор и активирует подписанный с действующими датами', () => {
    expect(contractLifecycleTarget('active', { start: null, end: '2026-10-28' }, '2026-10-29')).toBe('expired');
    expect(contractLifecycleTarget('signed', { start: '2026-10-29', end: '2027-01-01' }, '2026-10-29')).toBe('active');
    expect(contractLifecycleTarget('cancelled', { start: null, end: '2026-10-28' }, '2026-10-29')).toBeNull();
  });
  it('выбирает ближайшее окно и не напоминает после окончания', () => {
    expect([31,30,15,14,8,7,0,-1].map(renewalWindow)).toEqual([null,30,30,14,14,7,7,null]);
  });
});
