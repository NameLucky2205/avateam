import { afterEach, describe, expect, it } from 'vitest';
import { setDefaultLocale, setLocaleProvider } from './core.js';
import {
  defaultCurrency,
  formatDate,
  formatMoney,
  formatNumber,
  intlLocale,
  pluralRu,
  setCurrencyProvider,
  setDefaultCurrency,
} from './format.js';

afterEach(() => {
  setLocaleProvider(null);
  setDefaultLocale('ru');
  setCurrencyProvider(null);
  setDefaultCurrency(null);
});

describe('i18n format', () => {
  it('formats money in ru-RU and en-US with correct currency placement', () => {
    expect(formatMoney(1250, { locale: 'ru' })).toBe('1\u00a0250\u00a0₽');
    expect(formatMoney(1250, { locale: 'en' })).toBe('$1,250');
    expect(formatMoney(-1250.5, { locale: 'en' })).toBe('-$1,250.50');
    expect(formatMoney(1250, { locale: 'en', showSign: true })).toBe('+$1,250');
    // Explicit currency is always respected even in en locale
    expect(formatMoney(100000, { locale: 'en', currency: 'RUB' })).toBe('100,000\u00a0₽');
    expect(formatMoney(1250, { locale: 'en', currency: 'EUR' })).toBe('€1,250');
    expect(formatMoney(null)).toBe('—');
  });

  it('derives default currency from locale unless overridden', () => {
    expect(defaultCurrency('ru')).toBe('RUB');
    expect(defaultCurrency('en')).toBe('USD');
    setDefaultCurrency('EUR');
    expect(defaultCurrency('en')).toBe('EUR');
    setCurrencyProvider(() => 'GBP');
    expect(defaultCurrency('en')).toBe('GBP');
  });

  it('formats dates without timezone drift for YYYY-MM-DD in both locales', () => {
    expect(intlLocale('ru')).toBe('ru-RU');
    expect(intlLocale('en')).toBe('en-US');
    expect(formatDate('2026-12-26', { locale: 'ru' })).toBe('26.12.2026');
    expect(formatDate('2026-12-26', { locale: 'en' })).toBe('12/26/2026');
    expect(formatDate('2026-12-26', { locale: 'en', monthStyle: 'short' })).toBe('Dec 26, 2026');
    expect(formatNumber(12345.6, { locale: 'en' })).toBe('12,345.6');
    expect(pluralRu(5, 'день', 'дня', 'дней')).toBe('дней');
  });
});
