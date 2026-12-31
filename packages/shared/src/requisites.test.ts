import { describe, expect, it } from 'vitest';
import { isEmail, isValidInn, isValidOgrn, phoneError, requisiteError } from './requisites';

describe('реквизиты контрагента: формат и контрольные суммы (жучок №118)', () => {
  it('ИНН из жучка «12345» и с неверной контрольной суммой — ошибка по-русски', () => {
    expect(requisiteError('inn', '12345')).toMatch(/^ИНН — 10 цифр/);
    expect(requisiteError('inn', '7707083894')).toMatch(/контрольной суммы/);
    expect(isValidInn('7707083893')).toBe(true);
    expect(isValidInn('500100732259')).toBe(true);
    expect(requisiteError('inn', ' 7707083893 ')).toBeNull();
  });

  it('КПП «1» — ошибка; 9 цифр и буквы в 5–6 позиции — норма', () => {
    expect(requisiteError('kpp', '1')).toMatch(/^КПП — 9 знаков/);
    expect(requisiteError('kpp', '773601001')).toBeNull();
    expect(requisiteError('kpp', '7736AB001')).toBeNull();
  });

  it('ОГРН и ОГРНИП с контрольной цифрой', () => {
    expect(isValidOgrn('1027700132195')).toBe(true);
    expect(isValidOgrn('304500116000157')).toBe(true);
    expect(requisiteError('ogrn', '1027700132196')).toMatch(/контрольной цифры/);
    expect(requisiteError('ogrn', '123')).toMatch(/13 цифр/);
  });

  it('банковские: БИК 9 цифр, счета 20 цифр', () => {
    expect(requisiteError('bank_bik', '044525225')).toBeNull();
    expect(requisiteError('bank_bik', '04452522')).toMatch(/^БИК — 9 цифр/);
    expect(requisiteError('bank_account', '40702810938000012345')).toBeNull();
    expect(requisiteError('bank_corr', '3010181040000000022')).toMatch(/^Корр. счёт — 20 цифр/);
    // Иностранный банк: SWIFT и IBAN.
    expect(requisiteError('bank_bik', 'DEUTDEFF')).toBeNull();
    expect(requisiteError('bank_account', 'DE89 3704 0044 0532 0130 00')).toBeNull();
  });

  it('пустое значение и чужой ключ — не ошибка', () => {
    expect(requisiteError('inn', '')).toBeNull();
    expect(requisiteError('inn', null)).toBeNull();
    expect(requisiteError('title', 'abc')).toBeNull();
    expect(requisiteError('inn', 7707083893)).toBe('Реквизит должен быть строкой');
  });

  it('телефон «abc» — ошибка; номер с добавочным и несколько номеров — норма (#731)', () => {
    expect(phoneError('abc')).toMatch(/только цифры/);
    expect(phoneError('fax 79001234567')).toMatch(/только цифры/);
    expect(phoneError('+7 (495) 000-01-63 доб. 123, abc')).toMatch(/только цифры/);
    expect(phoneError('+7 (495) 000-01-63 x')).toMatch(/только цифры/);
    expect(phoneError('12')).toMatch(/мало цифр/);
    expect(phoneError('доб. 12345')).toMatch(/мало цифр/);
    expect(phoneError('x12345')).toMatch(/мало цифр/);
    expect(phoneError('+7 (900) 123-45-67')).toBeNull();
    expect(phoneError('8 (495) 000-11-11 доб. 123')).toBeNull();
    expect(phoneError('+7 (495) 000-01-63 (доб. 123)')).toBeNull();
    expect(phoneError('+7 (495) 000-01-63 внутр. 45')).toBeNull();
    expect(phoneError('+7 (495) 000-01-63 ext. 123')).toBeNull();
    expect(phoneError('+7 (495) 000-01-63 x123')).toBeNull();
    expect(phoneError('+7 (495) 000-01-63 #123')).toBeNull();
    expect(phoneError('+7 (495) 000-01-63 доб. 123, +7 (495) 000-01-64 ext. 45')).toBeNull();
    expect(phoneError('42-11-11, 42-22-22')).toBeNull();
    expect(phoneError('  ')).toBeNull();
  });

  it('почта без @ — не почта', () => {
    expect(isEmail('qa@example.com')).toBe(true);
    expect(isEmail('qa.example.com')).toBe(false);
  });
});
