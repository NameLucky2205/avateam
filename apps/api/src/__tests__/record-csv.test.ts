import { describe, expect, it } from 'vitest';
import { columnTarget, csvDate, csvDateTime, fieldCell, parseFieldCell } from '../record-csv.js';
import { detectDelimiter, parseCsv, toCsv } from '../import-export.js';

/*
 * Жучок №160: выгрузка шла техническими ключами (id, title, status=lost,
 * dueAt), датами в UTC («2026-01-20T00:00:00.000Z») и через запятую — русский
 * Excel не делил её на колонки. Файл — для человека, импорт читает его обратно.
 */
describe('ячейки выгрузки', () => {
  it('даты — в поясе пользователя, с годом', () => {
    expect(csvDateTime('2026-01-20T00:00:00.000Z', 'Asia/Yakutsk')).toBe('20.01.2026 09:00');
    expect(csvDateTime(new Date('2026-10-17T10:02:00Z'), 'Europe/Moscow')).toBe('17.10.2026 13:02');
    expect(csvDateTime(null, 'UTC')).toBe('');
    expect(csvDate('2026-01-20')).toBe('20.01.2026');
  });

  it('число с запятой, да/нет, список через запятую', () => {
    expect(fieldCell({ type: 'money' }, 1500.5, 'UTC')).toBe('1500,5');
    expect(fieldCell({ type: 'checkbox' }, true, 'UTC')).toBe('да');
    expect(fieldCell({ type: 'multilist' }, ['a', 'b'], 'UTC')).toBe('a, b');
    expect(fieldCell({ type: 'date' }, '2026-03-24', 'UTC')).toBe('24.03.2026');
  });

  it('импорт читает то, что отдала выгрузка', () => {
    expect(parseFieldCell({ type: 'money' }, '1 500,5', 'UTC')).toBe(1500.5);
    expect(parseFieldCell({ type: 'checkbox' }, 'да', 'UTC')).toBe(true);
    expect(parseFieldCell({ type: 'date' }, '24.03.2026', 'UTC')).toBe('2026-03-24');
    expect(parseFieldCell({ type: 'datetime' }, '20.01.2026 09:00', 'Asia/Yakutsk')).toBe('2026-01-20T00:00:00.000Z');
    expect(parseFieldCell({ type: 'multilist' }, 'a, b', 'UTC')).toEqual(['a', 'b']);
    expect(parseFieldCell({ type: 'string' }, '  ', 'UTC')).toBeNull();
  });

  // GitLab #98: импорт и ручной ввод разбирают число одним правилом.
  it('«1 234,50» — 1 234,5; «1e3» и «0x1F» — не числа, а текст для проверки полей', () => {
    expect(parseFieldCell({ type: 'money' }, '1 234,50', 'UTC')).toBe(1234.5);
    expect(parseFieldCell({ type: 'money' }, '1\u00a0234,50', 'UTC')).toBe(1234.5);
    expect(parseFieldCell({ type: 'number' }, '1e3', 'UTC')).toBe('1e3');
    expect(parseFieldCell({ type: 'money' }, '0x1F', 'UTC')).toBe('0x1F');
    expect(parseFieldCell({ type: 'money' }, 'abc', 'UTC')).toBe('abc');
  });

  it('колонку узнаём и по названию, и по старому ключу', () => {
    const fields = [{ key: 'amount', name: 'Сумма сделки' }];
    expect(columnTarget('Название', fields)).toEqual({ kind: 'builtin', key: 'title' });
    expect(columnTarget('title', fields)).toEqual({ kind: 'builtin', key: 'title' });
    expect(columnTarget('statusName', fields)).toEqual({ kind: 'builtin', key: 'status' });
    expect(columnTarget('Сумма сделки', fields)).toEqual({ kind: 'field', key: 'amount' });
    expect(columnTarget('amount', fields)).toEqual({ kind: 'field', key: 'amount' });
    expect(columnTarget('Что-то', fields)).toBeNull();
  });
});

describe('разделитель', () => {
  it('«;» выгрузки и «,» старых файлов узнаются по первой строке', () => {
    expect(detectDelimiter('Название;Сумма\nА;1,5')).toBe(';');
    expect(detectDelimiter('title,amount\nА,1')).toBe(',');
    expect(detectDelimiter('"a;b",c\n')).toBe(',');
  });
  it('круг: запятая внутри ячейки при «;» не мешает', () => {
    const m = [['Название', 'Сумма'], ['Сделка, №1', '1500,5']];
    const csv = toCsv(m, ';');
    expect(csv).toBe('Название;Сумма\r\nСделка, №1;1500,5');
    expect(parseCsv(csv)).toEqual(m);
  });
});
