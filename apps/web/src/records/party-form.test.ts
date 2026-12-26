import { describe, expect, it } from 'vitest';
import { partyFieldError, partyFormErrors } from './party-form';

const KEYS = ['phone', 'email', 'inn', 'kpp', 'legal_name'];

describe('форма контрагента: ошибки по-русски до отправки (жучок №118)', () => {
  it('ИНН «12345», КПП «1», телефон «abc» и почта без @ — у каждого поля своя ошибка', () => {
    const errors = partyFormErrors({ inn: '12345', kpp: '1', phone: 'abc', email: 'qa.example.com', legal_name: 'ООО' }, null, KEYS);
    expect(Object.keys(errors).sort()).toEqual(['email', 'inn', 'kpp', 'phone']);
    expect(errors.email).toBe('Email: укажите адрес вида name@example.ru');
    expect(errors.inn).toMatch(/^ИНН/);
  });

  it('пустые поля и верные значения — без ошибок', () => {
    expect(partyFormErrors({ inn: '7707083893', kpp: '773601001', phone: '+7 914 000-00-00', email: '', legal_name: '' }, null, KEYS))
      .toEqual({});
  });

  it('при правке старое битое значение не мешает, новое — проверяется', () => {
    const original = { inn: '12345', kpp: '', phone: '', email: '', legal_name: '' };
    expect(partyFormErrors({ ...original, phone: '+7 914 000-00-00' }, original, KEYS)).toEqual({});
    expect(partyFormErrors({ ...original, kpp: '12' }, original, KEYS)).toHaveProperty('kpp');
  });

  it('поле не из реквизитов не проверяется', () => {
    expect(partyFieldError('legal_name', 'что угодно')).toBeNull();
  });
});
