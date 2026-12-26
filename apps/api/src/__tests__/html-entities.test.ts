// Сущности в тексте писем и комментариев: что человек видит в ленте.
import { describe, test, expect } from 'vitest';
import { decodeHtmlEntities, hasHtmlEntities } from '../html-entities.js';

describe('decodeHtmlEntities', () => {
  test('кавычки и тире из переписки разбираются', () => {
    expect(decodeHtmlEntities('Договор &laquo;Поставка&raquo; &mdash; на согласовании'))
      .toBe('Договор «Поставка» — на согласовании');
  });

  test('неразрывный пробел становится пробелом', () => {
    expect(decodeHtmlEntities('1&nbsp;000&nbsp;₽')).toBe('1 000 ₽');
  });

  test('числовые сущности — десятичные и шестнадцатеричные', () => {
    expect(decodeHtmlEntities('&#1055;&#1088;&#1080;&#1074;&#1077;&#1090;')).toBe('Привет');
    expect(decodeHtmlEntities('&#x41;&#x42;')).toBe('AB');
  });

  test('базовая пятёрка работает как раньше', () => {
    expect(decodeHtmlEntities('&amp;&lt;&gt;&quot;&apos;')).toBe('&<>"\'');
  });

  test('неизвестное имя остаётся как есть — молча съедать текст нельзя', () => {
    expect(decodeHtmlEntities('цена &foo; рублей')).toBe('цена &foo; рублей');
  });

  test('битые коды не роняют разбор', () => {
    expect(decodeHtmlEntities('&#0; &#1114112; &#xD800;')).toBe('&#0; &#1114112; &#xD800;');
  });

  test('строка без амперсанда возвращается той же', () => {
    const s = 'обычный текст';
    expect(decodeHtmlEntities(s)).toBe(s);
  });

  test('hasHtmlEntities отличает текст с сущностями от чистого', () => {
    expect(hasHtmlEntities('1&nbsp;000')).toBe(true);
    expect(hasHtmlEntities('1 000')).toBe(false);
    expect(hasHtmlEntities('a &unknown; b')).toBe(false);
  });
});
