import { describe, expect, it } from 'vitest';
import { cleanMailPlainText, cleanMailPreview, initials, pluralLetters } from './mail-types';

describe('mail-types: initials() (W2-03)', () => {
  it('срезает кавычки-ёлочки и знаки препинания на границах слов', () => {
    expect(initials('ИП «СтройМонтаж»')).toBe('ИС');
    expect(initials('АО «Альфа»')).toBe('АА');
    expect(initials('ПАО «Сбербанк»')).toBe('ПС');
    expect(initials('ООО "Техновектор"')).toBe('ОТ');
    expect(initials('«Ромашка»')).toBe('РО');
    expect(initials('«Иван Петров»')).toBe('ИП');
    expect(initials('Иван — Менеджер')).toBe('ИМ');
    expect(initials('(Тест)')).toBe('ТЕ');
  });

  it('сохраняет обычные имена, адреса и пустые значения', () => {
    expect(initials('Елена Петровна Морозова')).toBe('ЕП');
    expect(initials('sales@example.com')).toBe('SA');
    expect(initials('«»')).toBe('?');
    expect(initials('   ')).toBe('?');
    expect(initials(null)).toBe('?');
  });
});

describe('mail-types: pluralLetters()', () => {
  it('правильно склоняет «письмо / письма / писем»', () => {
    expect(pluralLetters(1)).toBe('письмо');
    expect(pluralLetters(2)).toBe('письма');
    expect(pluralLetters(3)).toBe('письма');
    expect(pluralLetters(4)).toBe('письма');
    expect(pluralLetters(5)).toBe('писем');
    expect(pluralLetters(11)).toBe('писем');
    expect(pluralLetters(12)).toBe('писем');
    expect(pluralLetters(14)).toBe('писем');
    expect(pluralLetters(21)).toBe('письмо');
    expect(pluralLetters(22)).toBe('письма');
    expect(pluralLetters(25)).toBe('писем');
    expect(pluralLetters(111)).toBe('писем');
    expect(pluralLetters(121)).toBe('письмо');
  });
});

describe('mail-types: очистка Outlook replmarker и [cid:...]', () => {
  it('cleanMailPreview удаляет replmarker и [cid:image...]', () => {
    expect(cleanMailPreview('replmarker Добрый день! [cid:image001.png@01DB1234.5678] Во вложении счёт.'))
      .toBe('Добрый день! Во вложении счёт.');
    expect(cleanMailPreview('[ReplMarker] Привет')).toBe('Привет');
  });

  it('cleanMailPreview показывает [вложение], если кроме [cid:...] текста не было', () => {
    expect(cleanMailPreview('[cid:image001.png@01DB1234.5678]')).toBe('[вложение]');
    expect(cleanMailPreview('replmarker [cid:image002.jpg@01DB]')).toBe('[вложение]');
    expect(cleanMailPreview('replmarker')).toBe('');
  });

  it('cleanMailPlainText сохраняет переносы строк и очищает служебные строки Outlook', () => {
    const raw = 'replmarker\nДобрый день!\n[cid:image001.png@01DC1234.5678]\nС уважением, Иван';
    expect(cleanMailPlainText(raw)).toBe('Добрый день!\n\nС уважением, Иван');
    expect(cleanMailPlainText('[cid:image001.png@01DC]')).toBe('[вложение]');
    expect(cleanMailPlainText('Обычное письмо\n  с отступом')).toBe('Обычное письмо\n  с отступом');
  });
});
