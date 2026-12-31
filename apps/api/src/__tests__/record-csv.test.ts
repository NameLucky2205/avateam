import { describe, expect, it } from 'vitest';
import {
  columnTarget,
  csvDate,
  csvDateTime,
  fieldCell,
  fieldExportHeader,
  parseCsvDate,
  parseCsvDateTime,
  parseCsvRecordTimestamp,
  parseFieldCell,
  resolveCsvColumns,
  stripCsvFormulaGuard,
} from '../record-csv.js';
import { detectDelimiter, parseCsv, toCsv } from '../import-export.js';
import { validateFieldData } from '../field-validate.js';
import { validateCompositeData } from '../records/validation.js';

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
    expect(columnTarget('Исполнители', fields)).toEqual({ kind: 'builtin', key: 'assignees' });
    expect(columnTarget('Начало', fields)).toEqual({ kind: 'builtin', key: 'startAt' });
    expect(columnTarget('Срок', fields)).toEqual({ kind: 'builtin', key: 'dueAt' });
    expect(columnTarget('Сумма сделки', fields)).toEqual({ kind: 'field', key: 'amount' });
    expect(columnTarget('amount', fields)).toEqual({ kind: 'field', key: 'amount' });
    expect(columnTarget('Что-то', fields)).toBeNull();
  });

  // #533: ссылки и составные/объектные поля round-trip
  it('разбирает ссылки как положительные целые id и составные/объектные поля как JSON (#533)', () => {
    for (const type of ['contact', 'employee', 'directory', 'task', 'project']) {
      expect(parseFieldCell({ type }, fieldCell({ type }, 123, 'UTC'), 'UTC')).toBe(123);
      expect(parseFieldCell({ type }, '0', 'UTC')).toBe('0');
      expect(parseFieldCell({ type }, '-5', 'UTC')).toBe('-5');
      expect(parseFieldCell({ type }, '12.5', 'UTC')).toBe('12.5');
      expect(parseFieldCell({ type }, 'abc', 'UTC')).toBe('abc');
    }

    const address = { street: 'Ленина 1', city: 'Якутск' };
    expect(parseFieldCell({ type: 'address' }, fieldCell({ type: 'address' }, address, 'UTC'), 'UTC')).toEqual(address);

    const currency = { amount: 1500, code: 'RUB' };
    expect(parseFieldCell({ type: 'currency' }, fieldCell({ type: 'currency' }, currency, 'UTC'), 'UTC')).toEqual(currency);

    const phoneObj = { number: '+7 914 000-00-00', label: 'Мобильный' };
    expect(parseFieldCell({ type: 'phone_field' }, fieldCell({ type: 'phone_field' }, phoneObj, 'UTC'), 'UTC')).toEqual(phoneObj);

    const period = { from: '2026-01-01', to: '2026-01-31' };
    expect(parseFieldCell({ type: 'period' }, fieldCell({ type: 'period' }, period, 'UTC'), 'UTC')).toEqual(period);

    // Невалидный JSON, массив и prototype-pollution остаются строкой и отклоняются валидацией
    expect(parseFieldCell({ type: 'address' }, '{broken', 'UTC')).toBe('{broken');
    expect(parseFieldCell({ type: 'address' }, '[1,2]', 'UTC')).toBe('[1,2]');
    expect(parseFieldCell({ type: 'address' }, '{"__proto__":{"polluted":true}}', 'UTC')).toBe('{"__proto__":{"polluted":true}}');

    // M1: глубокая вложенность > 20 уровней закрывается fail-closed (не пропускает __proto__ и глубокие структуры)
    let deepProto = '{"__proto__":{"polluted":true}}';
    let deepBenign = '{"leaf":1}';
    for (let i = 0; i < 22; i++) {
      deepProto = `{"a":${deepProto}}`;
      deepBenign = `{"a":${deepBenign}}`;
    }
    expect(parseFieldCell({ type: 'address' }, deepProto, 'UTC')).toBe(deepProto);
    expect(parseFieldCell({ type: 'address' }, deepBenign, 'UTC')).toBe(deepBenign);

    let deepArray = '1';
    for (let i = 0; i < 22; i++) {
      deepArray = `[${deepArray}]`;
    }
    const deepArrayObj = `{"a":${deepArray}}`;
    expect(parseFieldCell({ type: 'address' }, deepArrayObj, 'UTC')).toBe(deepArrayObj);

    // Вложенность в пределах лимита (<= 20) по-прежнему разбирается
    let shallow = '{"leaf":1}';
    for (let i = 0; i < 5; i++) {
      shallow = `{"a":${shallow}}`;
    }
    expect(parseFieldCell({ type: 'address' }, shallow, 'UTC')).toEqual(JSON.parse(shallow));

    const schemaFields = [
      { key: 'client', name: 'Контакт', type: 'contact', options: {} },
      { key: 'addr', name: 'Адрес', type: 'address', options: {} },
      { key: 'per', name: 'Период', type: 'period', options: {} },
    ];
    const parsedData = {
      client: parseFieldCell({ type: 'contact' }, '123', 'UTC'),
      addr: parseFieldCell({ type: 'address' }, JSON.stringify(address), 'UTC'),
      per: parseFieldCell({ type: 'period' }, JSON.stringify(period), 'UTC'),
    };
    expect(() => validateCompositeData(schemaFields, parsedData)).not.toThrow();
    expect(() => validateFieldData(schemaFields, parsedData)).not.toThrow();
  });

  // #534: защитный апостроф экспорта снимается на импорте, обычный текст с кавычкой не страдает
  it('снимает ровно один защитный апостроф перед =/+/-/@/\\t/\\r и сохраняет исходные значения (#534)', () => {
    const original = [['Телефон', 'Описание', 'Формула', 'Упоминание', 'Обычная кавычка', 'Двойной апостроф'],
      ['+7 914 000-00-00', '- пункт списка', '=SUM(A1:A2)', '@user', "'ОАО Ромашка'", "''+7"]];
    const csv = toCsv(original, ';');
    // Экспорт по-прежнему защищает опасные префиксы
    expect(csv).toContain("'+7 914 000-00-00");
    expect(csv).toContain("'- пункт списка");
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain("'@user");

    const [, row] = parseCsv(csv);
    expect(parseFieldCell({ type: 'phone' }, row![0]!, 'UTC')).toBe('+7 914 000-00-00');
    expect(parseFieldCell({ type: 'text' }, row![1]!, 'UTC')).toBe('- пункт списка');
    expect(parseFieldCell({ type: 'string' }, row![2]!, 'UTC')).toBe('=SUM(A1:A2)');
    expect(parseFieldCell({ type: 'string' }, row![3]!, 'UTC')).toBe('@user');
    expect(parseFieldCell({ type: 'string' }, row![4]!, 'UTC')).toBe("'ОАО Ромашка'");
    expect(parseFieldCell({ type: 'string' }, row![5]!, 'UTC')).toBe("''+7");
    expect(stripCsvFormulaGuard("'\tindented")).toBe('\tindented');
  });

  // M2: симметричное снятие защитного апострофа при ведущих пробелах, NBSP и переносах
  it('нейтрализует и симметрично снимает защитный апостроф при ведущих пробелах, NBSP и переносах (M2)', () => {
    const payloads = [
      ' =HYPERLINK("http://evil.example","click")',
      '\n=cmd|\' /C calc\'!A0',
      '\r=1+1',
      '\u00a0+1+1',
      '   -2+3',
      '  @SUM(1+1)',
    ];
    const csv = toCsv([payloads], ';');
    const [parsed] = parseCsv(csv, ';');
    for (let i = 0; i < payloads.length; i++) {
      expect(parsed![i]!).toBe(`'${payloads[i]!}`);
      expect(stripCsvFormulaGuard(parsed![i]!)).toBe(payloads[i]!);
    }
    // Обычный текст в кавычках или с ведущим пробелом без формулы не изменяется
    expect(stripCsvFormulaGuard("'  обычный текст")).toBe("'  обычный текст");
    expect(stripCsvFormulaGuard("'ОАО Ромашка'")).toBe("'ОАО Ромашка'");
  });

  // #535: строгий разбор чекбокса (ИСТИНА/ЛОЖЬ и отказ на опечатках)
  it('распознаёт ИСТИНА/ЛОЖЬ и оставляет опечатки строкой для ошибки валидации (#535)', () => {
    for (const yes of ['1', 'true', 'TRUE', 'да', 'ДА', 'yes', 'YES', 'ИСТИНА', 'истина']) {
      expect(parseFieldCell({ type: 'checkbox' }, yes, 'UTC')).toBe(true);
    }
    for (const no of ['0', 'false', 'FALSE', 'нет', 'НЕТ', 'no', 'NO', 'ЛОЖЬ', 'ложь']) {
      expect(parseFieldCell({ type: 'checkbox' }, no, 'UTC')).toBe(false);
    }
    for (const bad of ['даа', 'неет', 'maybe', '2']) {
      expect(parseFieldCell({ type: 'checkbox' }, bad, 'UTC')).toBe(bad);
      expect(() => validateFieldData(
        [{ key: 'paid', name: 'Оплачено', type: 'checkbox', options: {} }],
        { paid: parseFieldCell({ type: 'checkbox' }, bad, 'UTC') },
      )).toThrow('Поле «Оплачено» должно быть значением да/нет');
    }
  });

  // #536: строгая проверка календарной даты и времени без переноса на соседний день
  it('не переносит несуществующие даты и время вне 00:00–23:59 (#536)', () => {
    expect(parseCsvDate('31.02.2026')).toBeNull();
    expect(parseCsvDate('29.02.2025')).toBeNull();
    expect(parseCsvDate('31.04.2026')).toBeNull();
    expect(parseCsvDate('2026-02-31')).toBeNull();
    expect(parseCsvDate('02.31.2026')).toBeNull();
    expect(parseCsvDate('20.01.2026 25:99')).toBeNull();
    expect(parseCsvDate('29.02.2024')).toBe('2024-02-29');

    expect(parseCsvDateTime('31.02.2026 10:00', 'Asia/Yakutsk')).toBeNull();
    expect(parseCsvDateTime('20.01.2026 25:99', 'Asia/Yakutsk')).toBeNull();
    expect(parseCsvDateTime('20.01.2026 24:00', 'Asia/Yakutsk')).toBeNull();
    expect(parseCsvDateTime('20.01.2026 10:60', 'Asia/Yakutsk')).toBeNull();
    expect(parseCsvDateTime('2026-02-31T10:00:00Z', 'UTC')).toBeNull();
    expect(parseCsvDateTime('29.02.2024 23:59', 'UTC')).toBe('2024-02-29T23:59:00.000Z');

    // parseFieldCell не должен возвращать перенесённый март/следующий день
    expect(parseFieldCell({ type: 'datetime' }, '31.02.2026 10:00', 'Asia/Yakutsk')).toBe('31.02.2026 10:00');
    expect(parseFieldCell({ type: 'datetime' }, '20.01.2026 25:99', 'Asia/Yakutsk')).toBe('20.01.2026 25:99');
    expect(parseFieldCell({ type: 'date' }, '31.02.2026', 'UTC')).toBe('31.02.2026');

    expect(parseCsvRecordTimestamp('30.12.2026', 'Asia/Yakutsk')).toBe('2026-12-30');
    expect(parseCsvRecordTimestamp('30.12.2026 10:00', 'Asia/Yakutsk')).toBe('2026-12-30T01:00:00.000Z');
    expect(parseCsvRecordTimestamp('31.02.2026 10:00', 'Asia/Yakutsk')).toBeNull();
  });

  // #538: приоритет пользовательского поля при совпадении названия с системной колонкой и round-trip экспорта
  it('не теряет пользовательское поле с названием системной колонки («Срок», «Статус») (#538)', () => {
    const fields = [
      { key: 'term', name: 'Срок' },
      { key: 'deal_state', name: 'Статус' },
      { key: 'amount', name: 'Сумма сделки' },
    ];
    expect(columnTarget('Срок', fields)).toEqual({ kind: 'field', key: 'term' });
    expect(columnTarget('Статус', fields)).toEqual({ kind: 'field', key: 'deal_state' });
    // Явные системные ключи по-прежнему адресуют системные колонки
    expect(columnTarget('dueAt', fields)).toEqual({ kind: 'builtin', key: 'dueAt' });
    expect(columnTarget('status', fields)).toEqual({ kind: 'builtin', key: 'status' });

    // При экспорте конфликтующие пользовательские поля получают суффикс [key]
    expect(fieldExportHeader(fields[0]!, fields)).toBe('Срок [term]');
    expect(fieldExportHeader(fields[1]!, fields)).toBe('Статус [deal_state]');
    expect(fieldExportHeader(fields[2]!, fields)).toBe('Сумма сделки');

    // Двухпроходный разбор заголовка из экспорта различает и пользовательские, и системные колонки
    const exportedHeader = ['№', 'Название', 'Статус', 'Срок [term]', 'Статус [deal_state]', 'Срок'];
    expect(resolveCsvColumns(exportedHeader, fields)).toEqual([
      { kind: 'builtin', key: 'id' },
      { kind: 'builtin', key: 'title' },
      { kind: 'builtin', key: 'status' },
      { kind: 'field', key: 'term' },
      { kind: 'field', key: 'deal_state' },
      { kind: 'builtin', key: 'dueAt' },
    ]);

    // В ручном файле с одной колонкой «Срок» значение идёт в пользовательское поле
    expect(resolveCsvColumns(['Название', 'Срок'], fields)).toEqual([
      { kind: 'builtin', key: 'title' },
      { kind: 'field', key: 'term' },
    ]);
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
