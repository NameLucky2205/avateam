import { describe, expect, it } from 'vitest';
import {
  amountFull, amountInWords, dateInZone, formatDate, formatDateQuoted, formatDateText,
  formatMoney, numberInWords, toCents, vatText,
} from '../ru-format.js';

/**
 * Русские форматы для договора. Ошибка здесь не видна в коде — она видна
 * в подписанном документе: «двадцать один рублей» или дата вчерашним числом
 * подрывают доверие ко всему договору. Поэтому проверяем по образцам, которые
 * юрист узнал бы с первого взгляда.
 */
const NBSP = ' ';

describe('дата договора', () => {
  it('пишется тремя принятыми способами', () => {
    expect(formatDate('2026-10-12')).toBe('12.10.2026');
    expect(formatDateText('2026-10-12')).toBe('12 октября 2026 г.');
    expect(formatDateQuoted('2026-10-12')).toBe('«12» октября 2026 г.');
  });

  it('день в кавычках — двумя цифрами, словами — без ведущего нуля', () => {
    expect(formatDate('2026-03-01')).toBe('01.03.2026');
    expect(formatDateText('2026-03-01')).toBe('1 марта 2026 г.');
    expect(formatDateQuoted('2026-03-01')).toBe('«01» марта 2026 г.');
  });

  it('месяцы стоят в родительном падеже', () => {
    const months = Array.from({ length: 12 }, (_, i) =>
      formatDateText(`2026-${String(i + 1).padStart(2, '0')}-05`)?.split(' ')[1]);
    expect(months).toEqual(['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
      'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']);
  });

  it('несуществующая или чужая по формату дата не превращается в текст', () => {
    expect(formatDate('2026-02-30')).toBeNull();
    expect(formatDateText('12.10.2026')).toBeNull();
    expect(formatDateQuoted('')).toBeNull();
    expect(formatDate('2026-13-01')).toBeNull();
  });

  it('«сегодня» считается в поясе аккаунта, а не по часам сервера', () => {
    // 00:30 по Москве 12 октября — в UTC это ещё 11 октября.
    const instant = new Date('2026-10-11T21:30:00Z');
    expect(dateInZone(instant, 'Europe/Moscow')).toBe('2026-10-12');
    expect(dateInZone(instant, 'UTC')).toBe('2026-10-11');
    expect(dateInZone(instant, 'Asia/Yakutsk')).toBe('2026-10-12');
  });
});

describe('сумма цифрами', () => {
  it('разряды разделены неразрывным пробелом, копейки — через запятую', () => {
    expect(formatMoney(12_000_000)).toBe(`120${NBSP}000,00`);
    expect(formatMoney(123_456_789_012)).toBe(`1${NBSP}234${NBSP}567${NBSP}890,12`);
    expect(formatMoney(100)).toBe('1,00');
    expect(formatMoney(5)).toBe('0,05');
    expect(formatMoney(99_999)).toBe('999,99');
  });

  it('копейки берутся точно, без ошибок плавающей точки', () => {
    expect(toCents('120000.10')).toBe(12_000_010);
    expect(toCents(120000.1)).toBe(12_000_010);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(1.005)).toBe(101);
    expect(toCents('1 234,56')).toBe(123_456);
    expect(toCents(`1${NBSP}234,5`)).toBe(123_450);
    expect(toCents(7)).toBe(700);
    // Третий знак после запятой округляется по-бухгалтерски, половина — вверх.
    expect(toCents('12.345')).toBe(1_235);
  });

  it('непонятное значение — это «нет суммы», а не ноль', () => {
    expect(toCents('abc')).toBeNull();
    expect(toCents('')).toBeNull();
    expect(toCents(null)).toBeNull();
    expect(toCents(-5)).toBeNull();
    expect(toCents(Number.NaN)).toBeNull();
    expect(toCents(1e20)).toBeNull();
    expect(toCents('1,234.56')).toBeNull();
    expect(toCents('1e5')).toBeNull();
  });
});

describe('сумма прописью', () => {
  it('рубль склоняется по последним цифрам', () => {
    expect(amountInWords(100)).toBe('один рубль 00 копеек');
    expect(amountInWords(200)).toBe('два рубля 00 копеек');
    expect(amountInWords(500)).toBe('пять рублей 00 копеек');
    expect(amountInWords(1_100)).toBe('одиннадцать рублей 00 копеек');
    expect(amountInWords(2_100)).toBe('двадцать один рубль 00 копеек');
    expect(amountInWords(11_100)).toBe('сто одиннадцать рублей 00 копеек');
  });

  it('тысяча — женского рода: одна тысяча, две тысячи', () => {
    expect(amountInWords(100_000)).toBe('одна тысяча рублей 00 копеек');
    expect(amountInWords(200_000)).toBe('две тысячи рублей 00 копеек');
    expect(amountInWords(500_000)).toBe('пять тысяч рублей 00 копеек');
    expect(amountInWords(2_100_000)).toBe('двадцать одна тысяча рублей 00 копеек');
    expect(amountInWords(1_100_000)).toBe('одиннадцать тысяч рублей 00 копеек');
    expect(amountInWords(12_000_000)).toBe('сто двадцать тысяч рублей 00 копеек');
  });

  it('миллионы и миллиарды — мужского рода', () => {
    expect(amountInWords(100_000_000)).toBe('один миллион рублей 00 копеек');
    expect(amountInWords(200_000_000)).toBe('два миллиона рублей 00 копеек');
    expect(amountInWords(100_000_000_000)).toBe('один миллиард рублей 00 копеек');
    expect(amountInWords(1_234_567_899)).toBe(
      'двенадцать миллионов триста сорок пять тысяч шестьсот семьдесят восемь рублей 99 копеек');
  });

  it('пустые разряды пропускаются', () => {
    expect(amountInWords(1_000_100)).toBe('десять тысяч один рубль 00 копеек');
    expect(amountInWords(100_000_000_100)).toBe('один миллиард один рубль 00 копеек');
  });

  it('копейки — цифрами, но со склонением слова', () => {
    expect(amountInWords(102)).toBe('один рубль 02 копейки');
    expect(amountInWords(2_101)).toBe('двадцать один рубль 01 копейка');
    expect(amountInWords(1_111)).toBe('одиннадцать рублей 11 копеек');
    expect(amountInWords(2_222)).toBe('двадцать два рубля 22 копейки');
    expect(amountInWords(1_205)).toBe('двенадцать рублей 05 копеек');
  });

  it('ноль и предельная сумма договора', () => {
    expect(amountInWords(0)).toBe('ноль рублей 00 копеек');
    expect(amountInWords(99_999_999_999_999)).toBe(
      'девятьсот девяносто девять миллиардов девятьсот девяносто девять миллионов '
      + 'девятьсот девяносто девять тысяч девятьсот девяносто девять рублей 99 копеек');
  });

  it('доллары и евро — со своими словами, неизвестная валюта — без выдумки', () => {
    expect(amountInWords(150, 'USD')).toBe('один доллар США 50 центов');
    expect(amountInWords(2_201, 'EUR')).toBe('двадцать два евро 01 цент');
    expect(amountInWords(100, 'XYZ')).toBeNull();
  });

  it('числительное прописью знает род', () => {
    expect(numberInWords(1, 'm')).toBe('один');
    expect(numberInWords(1, 'f')).toBe('одна');
    expect(numberInWords(2, 'f')).toBe('две');
    expect(numberInWords(40, 'm')).toBe('сорок');
    expect(numberInWords(0, 'm')).toBe('ноль');
  });

  it('цифры и пропись вместе, как пишут в разделе «Цена договора»', () => {
    expect(amountFull(12_000_000)).toBe(`120${NBSP}000,00 (сто двадцать тысяч) рублей 00 копеек`);
    expect(amountFull(2_101)).toBe('21,01 (двадцать один) рубль 01 копейка');
  });
});

describe('НДС', () => {
  it('выделяется из суммы по ставке из настроек', () => {
    expect(vatText(12_000_000, 22)).toBe(`в том числе НДС 22${NBSP}% — 21${NBSP}639,34 руб.`);
    expect(vatText(12_000_000, 20)).toBe(`в том числе НДС 20${NBSP}% — 20${NBSP}000,00 руб.`);
    expect(vatText(12_000_000, 5)).toBe(`в том числе НДС 5${NBSP}% — 5${NBSP}714,29 руб.`);
  });

  it('без НДС — так и написано, ставка 0 % — с нулевой суммой', () => {
    expect(vatText(12_000_000, null)).toBe('НДС не облагается');
    expect(vatText(12_000_000, 0)).toBe(`в том числе НДС 0${NBSP}% — 0,00 руб.`);
  });

  it('в валюте договора, а не всегда в рублях', () => {
    expect(vatText(12_000_000, 20, 'USD')).toBe(`в том числе НДС 20${NBSP}% — 20${NBSP}000,00 долл. США`);
    expect(vatText(12_000_000, 20, 'EUR')).toBe(`в том числе НДС 20${NBSP}% — 20${NBSP}000,00 евро`);
    expect(vatText(12_000_000, 20, 'CNY')).toBe(`в том числе НДС 20${NBSP}% — 20${NBSP}000,00 CNY`);
  });

  it('несуразная ставка не превращается в текст договора', () => {
    expect(vatText(12_000_000, -1)).toBeNull();
    expect(vatText(12_000_000, 150)).toBeNull();
    expect(vatText(12_000_000, 7.5)).toBeNull();
  });
});
