import { afterEach, describe, expect, it } from 'vitest';
import { setDefaultCurrency, setLocale } from '@/i18n';
import {
  emptyCompositeValue,
  fieldCurrencyCode,
  formatComposite,
  formatMoneyFieldValue,
  moneyFieldCurrencySymbol,
} from './composite-fields';

afterEach(async () => {
  setDefaultCurrency(null);
  await setLocale('ru');
});

describe('#672 composite-fields & money field currency options', () => {
  it('fieldCurrencyCode extracts and uppercases options.currency', () => {
    expect(fieldCurrencyCode({ currency: 'CNY' })).toBe('CNY');
    expect(fieldCurrencyCode({ currency: ' usd ' })).toBe('USD');
    expect(fieldCurrencyCode({ currency: '   ' })).toBeUndefined();
    expect(fieldCurrencyCode(null)).toBeUndefined();
  });

  it('emptyCompositeValue uses field options.currency instead of hardcoded RUB', () => {
    expect(emptyCompositeValue('currency', { currency: 'CNY' })).toEqual({ amount: undefined, code: 'CNY' });
    expect(emptyCompositeValue('currency', { currency: ' eur ' })).toEqual({ amount: undefined, code: 'EUR' });
    expect(emptyCompositeValue('currency')).toEqual({ amount: undefined, code: 'RUB' });
  });

  it('emptyCompositeValue falls back to defaultCurrency when field option is absent', async () => {
    setDefaultCurrency('USD');
    expect(emptyCompositeValue('currency')).toEqual({ amount: undefined, code: 'USD' });
    setDefaultCurrency(null);
    await setLocale('en');
    expect(emptyCompositeValue('currency')).toEqual({ amount: undefined, code: 'USD' });
  });

  it('formatComposite uses options.currency when stored code is missing', () => {
    const formatted = formatComposite('currency', { amount: 100 }, { currency: 'CNY' });
    expect(formatted).toMatch(/100/);
    expect(formatted).toMatch(/CN¥|¥|CNY/);
    expect(formatted).not.toContain('₽');
  });

  it('formatMoneyFieldValue and moneyFieldCurrencySymbol honor field options.currency', () => {
    expect(moneyFieldCurrencySymbol({ currency: 'CNY' })).toBe('¥');
    expect(moneyFieldCurrencySymbol({ currency: 'USD' })).toBe('$');
    expect(moneyFieldCurrencySymbol({ currency: 'AED' })).toBe('AED');
    expect(moneyFieldCurrencySymbol(null)).toBe('₽');

    expect(formatMoneyFieldValue(100, { currency: 'CNY' })).toBe('100\u00a0¥');
    expect(formatMoneyFieldValue(1234.5, { currency: 'USD' })).toBe('1\u00a0234,50\u00a0$');
    expect(formatMoneyFieldValue(100, null)).toBe('100\u00a0₽');
  });
});
