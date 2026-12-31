import { describe, expect, test } from 'vitest';
import {
  normalizeDateFields, normalizeNumberFields, validateDateRange, validateFieldData, validateRequiredFields, validateRequisiteData,
} from '../field-validate.js';

// Метамодельное поле для тестов: минимум, который использует валидатор.
const f = (key: string, type: string, options: unknown = null) =>
  ({ key, name: key, type, options } as Parameters<typeof validateFieldData>[0][number]);

describe('validateFieldData', () => {
  test('пропускает валидные значения всех простых типов', () => {
    const fields = [
      f('s', 'string'), f('t', 'text'), f('n', 'number'), f('m', 'money'),
      f('c', 'checkbox'), f('d', 'date'), f('dt', 'datetime'),
      f('l', 'list', { values: ['a', 'b'] }), f('ml', 'multilist', { values: ['x', 'y'] }),
      f('emp', 'employee'), f('ph', 'phone'), f('em', 'email'),
    ];
    expect(() => validateFieldData(fields, {
      s: 'строка', t: 'текст', n: 42, m: 199.9,
      c: true, d: '2026-08-18', dt: '2026-08-18T10:30:00Z',
      l: 'a', ml: ['x', 'y'], emp: 7, ph: '+7 900 000-00-00', em: 'user@example.com',
    })).not.toThrow();
  });

  test('границы числа из options: целое и диапазон (срок оплаты счёта)', () => {
    const days = [f('payment_days', 'number', { integer: true, min: 0, max: 365 })];
    expect(() => validateFieldData(days, { payment_days: 5 })).not.toThrow();
    expect(() => validateFieldData(days, { payment_days: '10' })).not.toThrow();
    expect(() => validateFieldData(days, { payment_days: null })).not.toThrow();
    expect(() => validateFieldData(days, { payment_days: 2.5 })).toThrow(/целым/);
    expect(() => validateFieldData(days, { payment_days: -1 })).toThrow(/меньше 0/);
    expect(() => validateFieldData(days, { payment_days: 400 })).toThrow(/больше 365/);
    // Без опций границ число любое, как раньше.
    expect(() => validateFieldData([f('n', 'number')], { n: -2.5 })).not.toThrow();
  });

  // Жучок №119: сделка создавалась с суммой −1 000 и вероятностью 150 % (границы — 0165).
  test('сумма сделки не меньше нуля, вероятность — от 0 до 100', () => {
    const deal = [f('amount', 'money', { currency: 'RUB', min: 0 }), f('probability', 'number', { min: 0, max: 100 })];
    expect(() => validateFieldData(deal, { amount: -1000 })).toThrow(/меньше 0/);
    expect(() => validateFieldData(deal, { amount: '-1000' })).toThrow(/меньше 0/);
    expect(() => validateFieldData(deal, { probability: 150 })).toThrow(/больше 100/);
    expect(() => validateFieldData(deal, { probability: -5 })).toThrow(/меньше 0/);
    expect(() => validateFieldData(deal, { amount: 0, probability: 100 })).not.toThrow();
  });

  test('текст и несуществующие календарные даты в поле даты отклоняются (#544)', () => {
    expect(() => validateFieldData([f('d', 'date')], { d: 'вчера вечером' })).toThrow(/датой/);
    expect(() => validateFieldData([f('dt', 'datetime')], { dt: 'not a date' })).toThrow(/датой/);
    expect(() => validateFieldData([f('d', 'date')], { d: '2026-02-31' })).toThrow(/датой/);
    expect(() => validateFieldData([f('d', 'date')], { d: '2026-02-29' })).toThrow(/датой/);
    expect(() => validateFieldData([f('dt', 'datetime')], { dt: '2026-02-31T10:00:00Z' })).toThrow(/датой/);
    expect(() => validateFieldData([f('d', 'date')], { d: '2024-02-29' })).not.toThrow();
  });

  test('текст в числовом поле отклоняется, числовая строка — допустима', () => {
    expect(() => validateFieldData([f('n', 'number')], { n: 'abc' })).toThrow(/числом/);
    expect(() => validateFieldData([f('m', 'money')], { m: {} })).toThrow(/числом/);
    // Инпуты браузера шлют строки — числовые строки принимаем (в т.ч. с запятой).
    expect(() => validateFieldData([f('n', 'number')], { n: '42' })).not.toThrow();
    expect(() => validateFieldData([f('m', 'money')], { m: '19,90' })).not.toThrow();
  });

  // GitLab #92: «1e5» сохранялось как 100 000 ₽, «0x1F» — как 31, а 16-значная
  // сумма выпадала из агрегатов, но попадала в Σ канбана.
  test('сумма сделки: экспонента, hex и 16 цифр отклоняются, «1 234,50» — принимается', () => {
    const deal = [f('amount', 'money', { currency: 'RUB', min: 0 })];
    expect(() => validateFieldData(deal, { amount: '1e5' })).toThrow(/должно быть числом: цифры/);
    expect(() => validateFieldData(deal, { amount: '0x1F' })).toThrow(/должно быть числом/);
    expect(() => validateFieldData(deal, { amount: 'Infinity' })).toThrow(/должно быть числом/);
    expect(() => validateFieldData(deal, { amount: '1234567890123456' })).toThrow(/не может быть больше 1\u00a0000\u00a0000\u00a0000\u00a0000/);
    expect(() => validateFieldData(deal, { amount: 1234567890123456 })).toThrow(/не может быть больше/);
    expect(() => validateFieldData(deal, { amount: '1 234,50' })).not.toThrow();
    expect(() => validateFieldData(deal, { amount: 1_000_000_000_000 })).not.toThrow();
  });

  // GitLab #93: «Сумма ежемесячной оплаты» договора принимала −1 и 10¹⁵ —
  // min 0 был только у поля amount.
  test('любое денежное поле без своих границ — от 0 до триллиона', () => {
    const monthly = [f('monthly', 'money', { currency: 'RUB' }), f('monthly_amount', 'money', { currency: 'RUB', decimals: 2 })];
    expect(() => validateFieldData(monthly, { monthly: -1 })).toThrow(/не может быть меньше 0/);
    expect(() => validateFieldData(monthly, { monthly_amount: 1e15 })).toThrow(/не может быть больше/);
    expect(() => validateFieldData(monthly, { monthly_amount: '12,345' })).toThrow(/не больше 2 знаков/);
    expect(() => validateFieldData(monthly, { monthly: 15000, monthly_amount: '15 000,50' })).not.toThrow();
    // Явный min поля главнее умолчания: отрицательные деньги можно разрешить.
    expect(() => validateFieldData([f('balance', 'money', { min: -1000 })], { balance: -500 })).not.toThrow();
  });

  test('checkbox принимает только boolean', () => {
    expect(() => validateFieldData([f('c', 'checkbox')], { c: 'true' })).toThrow();
    expect(() => validateFieldData([f('c', 'checkbox')], { c: 1 })).toThrow();
    expect(() => validateFieldData([f('c', 'checkbox')], { c: false })).not.toThrow();
  });

  test('list/multilist проверяют членство в списке значений', () => {
    const list = f('l', 'list', { values: ['a', 'b'] });
    expect(() => validateFieldData([list], { l: 'zzz' })).toThrow(/Недопустимое/);
    const ml = f('ml', 'multilist', { values: ['x'] });
    expect(() => validateFieldData([ml], { ml: ['x', 'zzz'] })).toThrow(/Недопустимое/);
    expect(() => validateFieldData([ml], { ml: 'x' })).toThrow(/набором/);
    // Без заданных values и без привязки к справочнику — свободный список.
    expect(() => validateFieldData([f('l', 'list')], { l: 'что угодно' })).not.toThrow();
    expect(() => validateFieldData([f('l', 'list', { values: [] })], { l: 'что угодно' })).not.toThrow();
  });

  test('#610: list/multilist, привязанный к пустому справочнику, отклоняет произвольные строки и допускает очистку', () => {
    const emptyDirList = f('kind', 'list', { directoryId: 10, values: [], directoryValues: [] });
    const emptyDirMulti = f('tags', 'multilist', { directoryId: 10, values: [], directoryValues: [] });
    const unresolvedDirList = f('raw_dir', 'list', { directoryId: '10' });

    for (const [field, payload] of [
      [emptyDirList, { kind: 'произвольная строка' }],
      [emptyDirList, { kind: '   ' }],
      [emptyDirMulti, { tags: ['произвольная строка'] }],
      [unresolvedDirList, { raw_dir: 'что угодно' }],
    ] as const) {
      let caught: unknown;
      try {
        validateFieldData([field], payload);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as { status?: number }).status).toBe(400);
      expect((caught as Error).message).toMatch(/Недопустимое.*справочнике нет значений/);
    }

    // Очистка и частичный патч без затрагивания поля остаются допустимыми.
    expect(() => validateFieldData([emptyDirList, emptyDirMulti], { kind: null, tags: [] })).not.toThrow();
    expect(() => validateFieldData([emptyDirList, emptyDirMulti], { kind: '', tags: null })).not.toThrow();
    expect(() => validateFieldData([emptyDirList, f('note', 'string')], { note: 'обновляем другое поле' })).not.toThrow();

    // Непустой справочник по-прежнему принимает только свои значения.
    const filledDirList = f('kind', 'list', { directoryId: 10, values: ['Опция 1'] });
    expect(() => validateFieldData([filledDirList], { kind: 'Опция 1' })).not.toThrow();
    expect(() => validateFieldData([filledDirList], { kind: 'Левая' })).toThrow(/Недопустимое/);
  });

  test('ссылочные типы принимают только положительный целый id', () => {
    for (const t of ['directory', 'contact', 'employee', 'task', 'project']) {
      expect(() => validateFieldData([f('r', t)], { r: 'семь' })).toThrow();
      expect(() => validateFieldData([f('r', t)], { r: -1 })).toThrow();
      expect(() => validateFieldData([f('r', t)], { r: 3.14 })).toThrow();
      expect(() => validateFieldData([f('r', t)], { r: 7 })).not.toThrow();
    }
  });

  test('email проверяется по формату', () => {
    expect(() => validateFieldData([f('em', 'email')], { em: 'не почта' })).toThrow(/email/);
    expect(() => validateFieldData([f('em', 'email')], { em: 'a@b.co' })).not.toThrow();
  });

  test('телефон «abc» отклоняется, номер с добавочным — нет (жучок №118)', () => {
    expect(() => validateFieldData([f('ph', 'phone')], { ph: 'abc' })).toThrow(/только цифры/);
    expect(() => validateFieldData([f('ph', 'phone')], { ph: '8 (4112) 42-11-11 доб. 5' })).not.toThrow();
  });

  test('телефон длиннее 500 символов отклоняется до разбора (#731)', () => {
    const over = `${'#'.repeat(501)}`;
    let caught: unknown;
    try {
      validateFieldData([f('ph', 'phone')], { ph: over });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as { status?: number }).status).toBe(400);
    expect((caught as Error).message).toMatch(/500/);

    const atLimit = `+7 900 000-00-00${' '.repeat(500 - 16)}`;
    expect(atLimit.length).toBe(500);
    expect(() => validateFieldData([f('ph', 'phone')], { ph: atLimit })).not.toThrow();
  });

  test('строковые типы отклоняют не-строки', () => {
    expect(() => validateFieldData([f('s', 'string')], { s: 42 })).toThrow(/строкой/);
    expect(() => validateFieldData([f('ph', 'phone')], { ph: [] })).toThrow(/строкой/);
  });

  test('null/пустая строка означают очистку и проходят всегда', () => {
    const fields = [f('d', 'date'), f('n', 'number'), f('l', 'list', { values: ['a'] })];
    expect(() => validateFieldData(fields, { d: null, n: '', l: null })).not.toThrow();
  });

  test('ключи вне метамодели (служебные _planfix*/_weeek*) не трогаются', () => {
    expect(() => validateFieldData([f('d', 'date')], {
      _planfixId: 'PF-123', _weeekDescription: '<p>html</p>',
    })).not.toThrow();
  });

  test('незатронутые поля не проверяются (патч частичный)', () => {
    // В патче только заголовочное поле — старое битое значение даты не мешает.
    expect(() => validateFieldData([f('d', 'date'), f('s', 'string')], { s: 'ok' })).not.toThrow();
  });

  test('composite и calc здесь не проверяются (ими занимаются другие слои)', () => {
    expect(() => validateFieldData([f('a', 'address'), f('cl', 'calc')], {
      a: 'не объект — но проверит validateCompositeData', cl: 'отрезает stripCalcKeys',
    })).not.toThrow();
  });
});

/**
 * Обязательность поля — не украшение формы.
 *
 * Галочка «обязательное» рисовала звёздочку, а сервер её не читал: поле было
 * обязательным только на вид. При этом закрывать дорогу старым записям нельзя —
 * на задачах без исполнителя это уже проходили.
 */
describe('validateRequiredFields', () => {
  const fields = [f('inn', 'string', { required: true }), f('note', 'string', {})];
  const status = (fn: () => unknown): number | undefined => {
    try { fn(); return undefined; } catch (e) { return (e as { status?: number }).status; }
  };

  test('новая запись без обязательного поля не создаётся', () => {
    expect(status(() => validateRequiredFields(fields, { note: 'что-то' }, 'create'))).toBe(400);
    expect(status(() => validateRequiredFields(fields, { inn: '7701234567' }, 'create'))).toBeUndefined();
  });

  test('пустая строка, пустой список и пустой объект считаются незаполненными', () => {
    expect(status(() => validateRequiredFields(fields, { inn: '   ' }, 'create'))).toBe(400);
    expect(status(() => validateRequiredFields(fields, { inn: [] }, 'create'))).toBe(400);
    expect(status(() => validateRequiredFields(fields, { inn: {} }, 'create'))).toBe(400);
    expect(status(() => validateRequiredFields(fields, { inn: { city: '   ' } }, 'create'))).toBe(400);
  });

  test('правка чужого поля у старой неполной записи проходит', () => {
    expect(status(() => validateRequiredFields(fields, { note: 'правим заметку' }, 'update'))).toBeUndefined();
  });

  test('очистить обязательное поле нельзя', () => {
    expect(status(() => validateRequiredFields(fields, { inn: '' }, 'update'))).toBe(400);
  });
});

describe('validateRequisiteData — реквизиты по ключу, без полей метамодели (жучок №118)', () => {
  test('ИНН «12345» и КПП «1» из жучка не сохраняются', () => {
    expect(() => validateRequisiteData({ inn: '12345' })).toThrow(/ИНН — 10 цифр/);
    expect(() => validateRequisiteData({ kpp: '1' })).toThrow(/КПП — 9 знаков/);
    expect(() => validateRequisiteData({ inn: '7707083894' })).toThrow(/контрольной суммы/);
  });

  test('верные реквизиты, очистка и прочие ключи проходят', () => {
    expect(() => validateRequisiteData({
      inn: '7707083893', kpp: '773601001', ogrn: '1027700132195', bank_bik: '044525225',
      bank_account: '40702810938000012345', title: 'abc', phone: 'не реквизит',
    })).not.toThrow();
    expect(() => validateRequisiteData({ inn: '', kpp: null })).not.toThrow();
    expect(() => validateRequisiteData(undefined)).not.toThrow();
  });
});

describe('normalizeNumberFields', () => {
  test('числовые строки становятся числами, прочее не трогается, вход не меняется', () => {
    const fields = [f('amount', 'money'), f('n', 'number'), f('s', 'string')];
    const input = { amount: '1 234,50', n: ' ', s: '42', _planfixId: '7' };
    expect(normalizeNumberFields(fields, input)).toEqual({ amount: 1234.5, n: null, s: '42', _planfixId: '7' });
    expect(input.amount).toBe('1 234,50');
  });
  test('без числовых строк возвращает тот же объект', () => {
    const input = { amount: 10 };
    expect(normalizeNumberFields([f('amount', 'money')], input)).toBe(input);
  });
});

// GitLab #100: дата «20.10.2026» из формы создания отвергалась, а Окончание
// раньше Начала сохранялось молча.
describe('даты договора: ДД.ММ.ГГГГ и пара «Начало — Окончание»', () => {
  const contract = [{ ...f('start', 'date'), name: 'Начало' }, { ...f('end', 'date'), name: 'Окончание' }, f('title2', 'string')];

  test('«20.10.2026» приводится к 2026-10-20 и проходит проверку типа', () => {
    const data = normalizeDateFields(contract, { start: '20.10.2026', title2: '20.10.2026' });
    expect(data).toEqual({ start: '2026-10-20', title2: '20.10.2026' });
    expect(() => validateFieldData(contract, data)).not.toThrow();
  });

  test('несуществующая дата по-прежнему отвергается', () => {
    const data = normalizeDateFields(contract, { start: '31.02.2026' });
    expect(() => validateFieldData(contract, data)).toThrow('Поле «Начало» должно быть датой');
  });

  test('без дат данные возвращаются тем же объектом', () => {
    const data = { title2: 'x' };
    expect(normalizeDateFields(contract, data)).toBe(data);
    expect(normalizeDateFields(contract, undefined)).toBeUndefined();
  });

  test('создание: Окончание раньше Начала — отказ с названиями полей', () => {
    expect(() => validateDateRange(contract, null, { start: '2026-10-20', end: '2026-10-10' }))
      .toThrow('«Окончание» (10.10.2026) не может быть раньше, чем «Начало» (20.10.2026)');
    expect(() => validateDateRange(contract, null, { start: '2026-10-10', end: '2026-10-10' })).not.toThrow();
  });

  test('правка одного поля сверяется с сохранённым вторым', () => {
    expect(() => validateDateRange(contract, { start: '2026-10-20' }, { end: '2026-10-10' })).toThrow(/Окончание/);
    expect(() => validateDateRange(contract, { end: '2026-10-10' }, { start: '2026-10-20' })).toThrow(/Окончание/);
  });

  test('старая запись с перепутанными датами правится, пока пару не трогают', () => {
    expect(() => validateDateRange(contract, { start: '2026-10-20', end: '2026-10-10' }, { title2: 'новое' })).not.toThrow();
  });
});
