import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSeedLocale,
  pickL,
  resolveSeedCurrency,
  resolveSeedLocale,
} from './seed-locale.mjs';

describe('packages/db/seed-locale', () => {
  it('normalizes supported locale tags case-insensitively', () => {
    assert.equal(normalizeSeedLocale('en'), 'en');
    assert.equal(normalizeSeedLocale('EN'), 'en');
    assert.equal(normalizeSeedLocale(' en-US '), 'en');
    assert.equal(normalizeSeedLocale('en_GB'), 'en');
    assert.equal(normalizeSeedLocale('ru'), 'ru');
    assert.equal(normalizeSeedLocale('RU-RU'), 'ru');
    assert.equal(normalizeSeedLocale('ru_RU'), 'ru');
    assert.equal(normalizeSeedLocale(''), null);
    assert.equal(normalizeSeedLocale('   '), null);
    assert.equal(normalizeSeedLocale('de-DE'), null);
    assert.equal(normalizeSeedLocale(undefined), null);
  });

  it('resolves locale from AVATEAM_DEFAULT_LOCALE, falling back to edition then ru', () => {
    assert.equal(resolveSeedLocale({}), 'ru');
    assert.equal(resolveSeedLocale({ AVATEAM_EDITION: 'enterprise' }), 'ru');
    assert.equal(resolveSeedLocale({ AVATEAM_EDITION: 'community' }), 'en');
    assert.equal(resolveSeedLocale({ AVATEAM_EDITION: ' Community ' }), 'en');

    // Explicit AVATEAM_DEFAULT_LOCALE always overrides edition.
    assert.equal(
      resolveSeedLocale({ AVATEAM_DEFAULT_LOCALE: 'ru', AVATEAM_EDITION: 'community' }),
      'ru',
    );
    assert.equal(
      resolveSeedLocale({ AVATEAM_DEFAULT_LOCALE: 'en-US', AVATEAM_EDITION: 'enterprise' }),
      'en',
    );
    assert.equal(
      resolveSeedLocale({ AVATEAM_DEFAULT_LOCALE: 'ru-RU' }),
      'ru',
    );
    // Unsupported explicit value falls back cleanly to edition / default.
    assert.equal(
      resolveSeedLocale({ AVATEAM_DEFAULT_LOCALE: 'fr', AVATEAM_EDITION: 'community' }),
      'en',
    );
    assert.equal(
      resolveSeedLocale({ AVATEAM_DEFAULT_LOCALE: 'fr' }),
      'ru',
    );
  });

  it('resolves currency from AVATEAM_DEFAULT_CURRENCY or derives from locale', () => {
    assert.equal(resolveSeedCurrency('en', {}), 'USD');
    assert.equal(resolveSeedCurrency('ru', {}), 'RUB');
    assert.equal(resolveSeedCurrency(undefined, {}), 'RUB');
    assert.equal(resolveSeedCurrency(undefined, { AVATEAM_EDITION: 'community' }), 'USD');
    assert.equal(resolveSeedCurrency(undefined, { AVATEAM_DEFAULT_LOCALE: 'en-US' }), 'USD');

    // Explicit 3-letter ISO currency overrides locale default.
    assert.equal(
      resolveSeedCurrency('en', { AVATEAM_DEFAULT_CURRENCY: 'eur' }),
      'EUR',
    );
    assert.equal(
      resolveSeedCurrency('ru', { AVATEAM_DEFAULT_CURRENCY: ' usd ' }),
      'USD',
    );
    assert.equal(
      resolveSeedCurrency('en', { AVATEAM_DEFAULT_CURRENCY: 'RUB' }),
      'RUB',
    );

    // Invalid currency codes fall back to locale default.
    assert.equal(
      resolveSeedCurrency('en', { AVATEAM_DEFAULT_CURRENCY: 'US' }),
      'USD',
    );
    assert.equal(
      resolveSeedCurrency('ru', { AVATEAM_DEFAULT_CURRENCY: '123' }),
      'RUB',
    );
    assert.equal(
      resolveSeedCurrency('en', { AVATEAM_DEFAULT_CURRENCY: '   ' }),
      'USD',
    );
  });

  it('reads process.env by default when env argument is omitted', () => {
    const prevLocale = process.env.AVATEAM_DEFAULT_LOCALE;
    const prevCurrency = process.env.AVATEAM_DEFAULT_CURRENCY;
    const prevEdition = process.env.AVATEAM_EDITION;
    try {
      delete process.env.AVATEAM_DEFAULT_LOCALE;
      delete process.env.AVATEAM_DEFAULT_CURRENCY;
      process.env.AVATEAM_EDITION = 'community';

      assert.equal(resolveSeedLocale(), 'en');
      assert.equal(resolveSeedCurrency(), 'USD');

      process.env.AVATEAM_DEFAULT_LOCALE = 'ru-RU';
      process.env.AVATEAM_DEFAULT_CURRENCY = 'eur';
      assert.equal(resolveSeedLocale(), 'ru');
      assert.equal(resolveSeedCurrency(), 'EUR');
    } finally {
      if (prevLocale === undefined) delete process.env.AVATEAM_DEFAULT_LOCALE;
      else process.env.AVATEAM_DEFAULT_LOCALE = prevLocale;
      if (prevCurrency === undefined) delete process.env.AVATEAM_DEFAULT_CURRENCY;
      else process.env.AVATEAM_DEFAULT_CURRENCY = prevCurrency;
      if (prevEdition === undefined) delete process.env.AVATEAM_EDITION;
      else process.env.AVATEAM_EDITION = prevEdition;
    }
  });

  it('pickL selects English for en and Russian otherwise', () => {
    assert.equal(pickL('en', 'Задача', 'Task'), 'Task');
    assert.equal(pickL('ru', 'Задача', 'Task'), 'Задача');
  });
});
