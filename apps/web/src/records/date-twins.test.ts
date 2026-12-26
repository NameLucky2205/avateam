import { describe, expect, it } from 'vitest';
import { isRedundantDateTwin } from './date-twins';

const end = { key: 'end', type: 'date' };
const start = { key: 'start', type: 'date' };

describe('дата-двойник системного срока в сводке карточки (жучки №153, №154)', () => {
  it('пустое поле «Срок» проекта рядом с системным сроком — лишнее', () => {
    expect(isRedundantDateTwin(end, { data: {}, startAt: null, dueAt: '2027-03-08T09:00:00.000Z' })).toBe(true);
    expect(isRedundantDateTwin(start, { data: { start: '' }, startAt: null, dueAt: null })).toBe(true);
  });

  it('та же дата, что системная, — лишняя; другая — на виду', () => {
    const due = new Date(2025, 5, 26, 12).toISOString();
    expect(isRedundantDateTwin(end, { data: { end: '2025-06-26' }, startAt: null, dueAt: due })).toBe(true);
    expect(isRedundantDateTwin(end, { data: { end: '2016-04-06' }, startAt: null, dueAt: due })).toBe(false);
  });

  it('другие поля и не-даты не трогаем', () => {
    expect(isRedundantDateTwin({ key: 'progress', type: 'number' }, { data: {}, startAt: null, dueAt: null })).toBe(false);
    expect(isRedundantDateTwin({ key: 'end', type: 'string' }, { data: {}, startAt: null, dueAt: null })).toBe(false);
  });
});
