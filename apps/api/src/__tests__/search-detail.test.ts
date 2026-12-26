import { describe, expect, it } from 'vitest';
import { contractDetail } from '../search.js';

describe('подпись договора в поиске (жучок №99)', () => {
  it('номер, дата и вид — чтобы различать договоры одного клиента', () => {
    expect(contractDetail('33', null, '2022-08-23', 'КриптоПро')).toBe('№ 33 от 23.08.2022 · КриптоПро');
  });
  it('что есть — то и показываем; ничего нет — null', () => {
    expect(contractDetail(null, null, '2024-01-15T00:00:00Z', '')).toBe('от 15.01.2024');
    expect(contractDetail(' ', null, null, 'Secret Net Studio')).toBe('Secret Net Studio');
    expect(contractDetail(undefined, undefined, 'не дата', undefined)).toBeNull();
  });

  // GitLab #126: «№ 120/26 от 20.10.2026» — дата «Начала», а договор от 19.10.2026.
  it('«от» — дата сформированной редакции, а не «Начало»', () => {
    expect(contractDetail('120/26', '2026-10-19', '2026-10-20T12:00:00.000Z', null)).toBe('№ 120/26 от 19.10.2026');
  });
});

describe('подпись договора: знак номера и дата из «Старта» (жучок №224)', () => {
  it('знак номера, уже стоящий в номере, не удваивается', () => {
    // #35056 на боевом: data.number = «№40-2023 ИКТ».
    expect(contractDetail('№40-2023 ИКТ', null, null, 'Secret Net Studio')).toBe('№ 40-2023 ИКТ · Secret Net Studio');
    expect(contractDetail('№ 7', null, null, null)).toBe('№ 7');
    expect(contractDetail('N 12/2024', null, null, null)).toBe('№ 12/2024');
    expect(contractDetail('#5', null, null, null)).toBe('№ 5');
    // Номер, который просто начинается с буквы N, не трогаем.
    expect(contractDetail('NSK-15', null, null, null)).toBe('№ NSK-15');
  });

  it('нет «Начала» — дата из «Старта» записи в поясе организации', () => {
    // «Старт» #35056: 2023-04-28 00:00 UTC — в Якутске то же 28-е.
    expect(contractDetail('№40-2023 ИКТ', null, null, 'Secret Net Studio', '2023-04-28T00:00:00Z', 'Asia/Yakutsk'))
      .toBe('№ 40-2023 ИКТ от 28.04.2023 · Secret Net Studio');
    // Поздний вечер по UTC — уже следующий день по Якутску.
    expect(contractDetail('1', null, null, null, new Date('2023-04-28T20:00:00Z'), 'Asia/Yakutsk')).toBe('№ 1 от 29.04.2023');
  });

  it('«Начало» главнее «Старта»', () => {
    expect(contractDetail('1', null, '2022-08-23', null, '2023-04-28T00:00:00Z', 'UTC')).toBe('№ 1 от 23.08.2022');
  });

  it('дата редакции главнее и «Начала», и «Старта»', () => {
    expect(contractDetail('1', '2026-10-19', '2022-08-23', null, '2023-04-28T00:00:00Z', 'UTC')).toBe('№ 1 от 19.10.2026');
  });

  it('битый «Старт» не ломает подпись', () => {
    expect(contractDetail('1', null, null, null, 'не дата', 'UTC')).toBe('№ 1');
  });
});
