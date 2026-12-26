import { describe, expect, it } from 'vitest';
import { feedTable, isLongText, paragraphs } from './feed-text';

/** Счёт, скопированный из письма в Planfix: так он лежит в record_actions (#52307). */
const INVOICE = '№\n\n   Наименование\n\n   Кол-во\n\n   Цена\n\n   Сумма\n\n  \n\n  \n'
  + '   1\n\n   Лицензия КриптоПро CSP\n\n   1\n\n   3 700,00\n\n   3 700,00\n\n  \n\n  \n'
  + '   Итого к оплате:\n\n   3 700,00\n\n    \n\n  \n\n  \n   В том числе НДС:\n\n   Без НДС\n';

describe('feedTable', () => {
  it('собирает таблицу из ячеек-абзацев и выравнивает числовые колонки вправо', () => {
    expect(feedTable(INVOICE)).toEqual({
      width: 5,
      rows: [
        ['№', 'Наименование', 'Кол-во', 'Цена', 'Сумма'],
        ['1', 'Лицензия КриптоПро CSP', '1', '3 700,00', '3 700,00'],
        ['Итого к оплате:', '3 700,00'],
        ['В том числе НДС:', 'Без НДС'],
      ],
      right: [true, false, true, true, true],
    });
  });

  it('абзацы, набранные человеком, таблицей не считает', () => {
    expect(feedTable('Добрый день!\n\nСчёт во вложении\n\nСпасибо\n\n\n\nИван\n\nМенеджер\n\nтел. 123')).toBeNull();
  });

  it('один длинный список из письма — не таблица', () => {
    expect(feedTable('Добрый день!\n\n• Отправьте "1"\n\n• Отправьте "2"\n\n• Отправьте "3"\n\n \n\n(одна цифра)')).toBeNull();
  });

  it('вопросы и ответы абзацами без чисел — не таблица, даже при ровных строках', () => {
    expect(feedTable('Есть 2 варианта:\n\n \n\n Локальная:\n\nСо стороны МИС приложение\n\nСо стороны ЛИС служба\n\n \n\n'
      + ' Через сервис:\n\nСо стороны МИС служба\n\nСо стороны ЛИС ничего')).toBeNull();
  });

  it('ячейка в несколько строк — это переписка, а не таблица', () => {
    expect(feedTable('Задача №1\n\n \n\n Анна > Отдел\n  \n15-09-2022 09:40 /\n  #\n \n \nТекст\n\n \n\n Анна > Отдел\n  \n15-09-2022 09:41 /\n  #\n \n \nЕщё')).toBeNull();
  });

  it('тысячи пустых строк подряд не подвешивают ленту', () => {
    const started = performance.now();
    expect(feedTable(`a \n b${'\n'.repeat(50_000)}z`)).toBeNull();
    expect(feedTable(`a${'<br>'.repeat(50_000)}z`)).toBeNull();
    expect(feedTable(`a${'\n \n\n'.repeat(30_000)}z`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('пустой текст и html без разрывов — не таблица', () => {
    expect(feedTable(null)).toBeNull();
    expect(feedTable('<table><tr><td>1</td><td>2</td></tr></table>')).toBeNull();
  });
});

describe('paragraphs', () => {
  it('режет по пустым строкам и сохраняет переносы внутри абзаца', () => {
    expect(paragraphs('Первая\nвторая\n\nТретья\n\n\n')).toEqual(['Первая\nвторая', 'Третья']);
  });
});

describe('isLongText', () => {
  it('короткая заметка не сворачивается, длинная — да', () => {
    expect(isLongText('Позвонить в пятницу', null)).toBe(false);
    expect(isLongText(Array.from({ length: 6 }, (_, i) => `Абзац ${i}`).join('\n\n'), null)).toBe(false);
    expect(isLongText(Array.from({ length: 14 }, (_, i) => `Строка ${i}`).join('\n'), null)).toBe(true);
    expect(isLongText('а'.repeat(1200), null)).toBe(true);
  });

  it('таблица сворачивается по числу строк', () => {
    const table = feedTable(INVOICE)!;
    expect(isLongText('', table)).toBe(false);
    expect(isLongText('', { ...table, rows: Array.from({ length: 12 }, () => table.rows[1]!) })).toBe(true);
  });
});
