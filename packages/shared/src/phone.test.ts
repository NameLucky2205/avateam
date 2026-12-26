import { describe, expect, it } from 'vitest';
import { phoneKey, phoneKeys } from './phone';

describe('phoneKey — один номер в разных записях', () => {
  it('+7, 8, 7 и десять цифр — один ключ', () => {
    for (const raw of ['+7 (900) 123-45-67', '89001234567', '79001234567', '9001234567', '8 900 123 45 67']) {
      expect(phoneKey(raw)).toBe('79001234567');
    }
  });

  it('городской с кодом города — тоже 7 и десять цифр', () => {
    expect(phoneKey('+7 (495) 000-01-63')).toBe('74950000163');
    expect(phoneKey('84950001983')).toBe('74950001983');
  });

  it('мусор и короткое — не номер', () => {
    expect(phoneKey('9')).toBeNull();
    expect(phoneKey('доб. 123')).toBeNull();
    expect(phoneKey(null)).toBeNull();
  });
});

describe('phoneKeys — несколько номеров в одном поле', () => {
  it('через запятую, точку с запятой, косую черту и перенос строки', () => {
    expect(phoneKeys('+7 (495) 0001983, 84950002983')).toEqual(['74950001983', '74950002983']);
    expect(phoneKeys('89001234567; +7 900 123-45-67\n9')).toEqual(['79001234567']);
  });
});
