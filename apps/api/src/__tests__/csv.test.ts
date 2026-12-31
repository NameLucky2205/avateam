import { describe, it, expect } from 'vitest';
import { parseCsv, toCsv } from '../import-export.js';

// Unit-тесты CSV-ядра (RFC4180): кавычки, экранирование, переносы, round-trip.

describe('parseCsv', () => {
  it('простой разбор', () => {
    expect(parseCsv('a,b\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('кавычки с запятой и переносом внутри поля', () => {
    expect(parseCsv('"a,b","c\nd"')).toEqual([['a,b', 'c\nd']]);
  });
  it('экранированные двойные кавычки ""', () => {
    expect(parseCsv('"a""b",x')).toEqual([['a"b', 'x']]);
  });
  it('CRLF между строками', () => {
    expect(parseCsv('a,b\r\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('хвостовые пустые строки отбрасываются', () => {
    expect(parseCsv('a\n\n')).toEqual([['a']]);
  });
});

describe('toCsv', () => {
  it('экранирует поля со спецсимволами', () => {
    expect(toCsv([['a,b', 'c"d', 'e\nf']])).toBe('"a,b","c""d","e\nf"');
  });
  it('обычные поля без кавычек', () => {
    expect(toCsv([['a', 'b'], ['1', '2']])).toBe('a,b\r\n1,2');
  });
  it('нейтрализует CSV formula injection, сохраняя отрицательные числа', () => {
    expect(toCsv([['=SUM(A1:A2)', '+1+1', '@cmd', '-2+3', '-123,45', '\t=1']])).toBe(
      '\'=SUM(A1:A2),\'+1+1,\'@cmd,\'-2+3,"-123,45",\'\t=1'
    );
  });
  it('нейтрализует обход formula injection через ведущие пробелы, NBSP и переносы строк (M2)', () => {
    const row = [
      ' =HYPERLINK("http://evil","click")',
      '\n=cmd|\' /C calc\'!A0',
      '\r=1+1',
      '\u00a0+1+1',
      ' -42',
      '-42',
      '  обычный текст',
    ];
    const [parsed] = parseCsv(toCsv([row], ';'), ';');
    expect(parsed).toEqual([
      '\' =HYPERLINK("http://evil","click")',
      '\'\n=cmd|\' /C calc\'!A0',
      '\'\r=1+1',
      '\'\u00a0+1+1',
      '\' -42',
      '-42',
      '  обычный текст',
    ]);
  });
});

describe('round-trip parse(stringify(x)) === x', () => {
  it('сохраняет запятые, кавычки, переносы', () => {
    const m = [['title', 'note'], ['Сделка, №1', 'строка "в кавычках"'], ['x', 'две\nстроки']];
    expect(parseCsv(toCsv(m))).toEqual(m);
  });
});
