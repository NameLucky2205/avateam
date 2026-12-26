import { describe, it, expect } from 'vitest';
import { lifeStateGroup, listCountLabel, listFooterText, presetCountsOf, recordsWord, LIFE_BUCKETS } from './list-counts';

/**
 * Жучки №133, №137: «570 из 2000 / 29990» — активные, посчитанные по первым
 * загруженным строкам, и через минуту «399 из 1800» при той же выборке.
 * Пресет теперь отбирает сервер, и подпись строится из его чисел.
 */
describe('пресет «Активные / Все / Архив» — условие для сервера', () => {
  it('«Все» — без условия, «Активные» и «Архив» — спец-поле lifeState', () => {
    expect(lifeStateGroup('all')).toBeNull();
    expect(lifeStateGroup('open')).toEqual({ logic: 'AND', items: [{ field: 'lifeState', op: 'eq', value: 'open' }] });
    expect(lifeStateGroup('archive')).toEqual({ logic: 'AND', items: [{ field: 'lifeState', op: 'eq', value: 'done' }] });
  });
  it('корзины счётчика совпадают с условиями пресетов', () => {
    expect(LIFE_BUCKETS.open).toEqual(lifeStateGroup('open'));
    expect(LIFE_BUCKETS.done).toEqual(lifeStateGroup('archive'));
  });
  it('числа пресетов: «Все» — total ответа, пропавшая корзина — ноль', () => {
    expect(presetCountsOf({ total: 29990, counts: { open: 4980, done: 25010 } }))
      .toEqual({ open: 4980, archive: 25010, all: 29990 });
    expect(presetCountsOf({ total: 3, counts: {} })).toEqual({ open: 0, archive: 0, all: 3 });
  });
});

describe('счётчик в шапке списка', () => {
  const base = { loading: false, preset: 'open' as const, presets: { open: 4980, archive: 25010, all: 29990 } };

  it('активные по всей базе из всех — а не по загруженному куску', () => {
    expect(listCountLabel({ ...base, shown: 2000, loaded: 2000, total: 4980 })).toBe('4980 из 29990');
  });
  it('пока догрузка идёт, число то же: оно серверное, а не длина загруженного', () => {
    expect(listCountLabel({ ...base, shown: 1800, loaded: 1800, total: 4980 })).toBe('4980 из 29990');
  });
  it('«Все» — одно число', () => {
    expect(listCountLabel({ ...base, preset: 'all', shown: 2000, loaded: 2000, total: 29990 })).toBe('29990');
  });
  it('числа пресетов не пришли — о скрытых молчим, а не пишем ноль', () => {
    expect(listCountLabel({ ...base, presets: null, shown: 63, loaded: 63, total: 63 })).toBe('63');
  });
  it('фильтры панели инструментов сузили загруженное — так и пишем', () => {
    expect(listCountLabel({ ...base, shown: 12, loaded: 2000, total: 4980 })).toBe('12 из 2000 / 4980');
    expect(listCountLabel({ ...base, shown: 12, loaded: 63, total: 63 })).toBe('12 из 63');
  });
  it('первая загрузка — многоточие, а не ноль', () => {
    expect(listCountLabel({ ...base, loading: true, shown: 0, loaded: 0, total: 0 })).toBe('…');
  });
});

describe('итог под списком (жучок №169)', () => {
  const presets = { open: 63, archive: 767, all: 830 };
  const base = { truncated: false, preset: 'open' as const, presets };

  it('показано меньше, чем всего, из-за пресета — «все 63 записи (из 830)»', () => {
    expect(listFooterText({ ...base, shown: 63, loaded: 63, total: 63 })).toBe('Показаны все 63 записи (из 830).');
    expect(listFooterText({ ...base, shown: 1, loaded: 1, total: 1 })).toBe('Показана 1 запись (из 830).');
  });
  it('фильтры над списком скрыли часть загруженного — так и пишем', () => {
    expect(listFooterText({ ...base, shown: 5, loaded: 63, total: 63 })).toBe('Показано 5 из 63 — остальные скрыты фильтрами над списком.');
  });
  it('всё на экране — просто число', () => {
    expect(listFooterText({ ...base, preset: 'all', shown: 830, loaded: 830, total: 830 })).toBe('Показаны все записи: 830.');
  });
  it('упёрлись в потолок догрузки', () => {
    expect(listFooterText({ ...base, truncated: true, shown: 2000, loaded: 2000, total: 4980 }))
      .toBe('Показаны первые 2000 из 4980 — уточните фильтр, чтобы увидеть остальные.');
  });
  it('склонение', () => {
    expect([1, 2, 5, 11, 21, 22, 25, 112].map(recordsWord))
      .toEqual(['запись', 'записи', 'записей', 'записей', 'запись', 'записи', 'записей', 'записей']);
  });
});
