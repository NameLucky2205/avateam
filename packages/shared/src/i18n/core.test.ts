import { afterEach, describe, expect, it } from 'vitest';
import {
  getDefaultLocale,
  getLocale,
  hasLocaleCatalog,
  i18n,
  interpolate,
  mergeLocaleCatalog,
  normalizeLocale,
  registerLocaleCatalog,
  setDefaultLocale,
  setLocaleProvider,
  t,
  tc,
  tp,
} from './core.js';

afterEach(() => {
  setLocaleProvider(null);
  setDefaultLocale('ru');
});

describe('i18n core', () => {
  it('defaults to ru and passes Russian strings through identically', () => {
    expect(getDefaultLocale()).toBe('ru');
    expect(getLocale()).toBe('ru');
    expect(hasLocaleCatalog('ru')).toBe(true);
    expect(t('Сохранить')).toBe('Сохранить');
    expect(t('Всего: {count}', { count: 42 })).toBe('Всего: 42');
    expect(i18n('Статический текст')).toBe('Статический текст');
  });

  it('normalizes BCP-47 and POSIX locale tags safely', () => {
    expect(normalizeLocale('en')).toBe('en');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('EN_GB')).toBe('en');
    expect(normalizeLocale('ru')).toBe('ru');
    expect(normalizeLocale('ru-RU')).toBe('ru');
    expect(normalizeLocale('de-DE')).toBeNull();
    expect(normalizeLocale('')).toBeNull();
    expect(normalizeLocale(null)).toBeNull();
  });

  it('translates registered English strings with prototype-safe single-pass interpolation', () => {
    registerLocaleCatalog('en', {
      'Сохранить': 'Save',
      'Привет, {name}!': 'Hello, {name}!',
      'status\u0004Новая': 'New',
      'deal\u0004Новая': 'Lead',
    });
    expect(hasLocaleCatalog('en')).toBe(true);
    expect(t('Сохранить', undefined, 'en')).toBe('Save');
    // Single-pass prevents recursive placeholder expansion from user input
    expect(t('Привет, {name}!', { name: '{other}' }, 'en')).toBe('Hello, {other}!');
    // Prototype keys like toString / constructor are ignored
    expect(interpolate('Value {toString} {constructor}', {})).toBe('Value {toString} {constructor}');
    // Disambiguation context
    expect(tc('status', 'Новая', undefined, 'en')).toBe('New');
    expect(tc('deal', 'Новая', undefined, 'en')).toBe('Lead');
    expect(tc('status', 'Новая', undefined, 'ru')).toBe('Новая');
  });

  it('uses active localeProvider and supports catalog merging', () => {
    registerLocaleCatalog('en', { 'Отмена': 'Cancel' });
    mergeLocaleCatalog('en', { 'Удалить': 'Delete' });
    let active: 'ru' | 'en' = 'ru';
    setLocaleProvider(() => active);

    expect(t('Отмена')).toBe('Отмена');
    active = 'en';
    expect(t('Отмена')).toBe('Cancel');
    expect(t('Удалить')).toBe('Delete');
    // Fallback to source when key missing
    expect(t('Непереведённый ключ')).toBe('Непереведённый ключ');
  });

  it('pluralizes Russian 3-form and English 2-form accurately', () => {
    expect(tp(1, ['задача', 'задачи', 'задач'], ['task', 'tasks'], 'ru')).toBe('задача');
    expect(tp(2, ['задача', 'задачи', 'задач'], ['task', 'tasks'], 'ru')).toBe('задачи');
    expect(tp(5, ['задача', 'задачи', 'задач'], ['task', 'tasks'], 'ru')).toBe('задач');
    expect(tp(11, ['задача', 'задачи', 'задач'], ['task', 'tasks'], 'ru')).toBe('задач');
    expect(tp(21, ['задача', 'задачи', 'задач'], ['task', 'tasks'], 'ru')).toBe('задача');
    expect(tp(1.5, ['день', 'дня', 'дней'], ['day', 'days'], 'ru')).toBe('дня');

    expect(tp(0, ['задача', 'задачи', 'задач'], ['task', 'tasks'], 'en')).toBe('tasks');
    expect(tp(1, ['задача', 'задачи', 'задач'], ['task', 'tasks'], 'en')).toBe('task');
    expect(tp(2, ['задача', 'задачи', 'задач'], ['task', 'tasks'], 'en')).toBe('tasks');
    expect(tp(-1, ['задача', 'задачи', 'задач'], ['task', 'tasks'], 'en')).toBe('task');
    expect(tp(1.5, ['день', 'дня', 'дней'], ['day', 'days'], 'en')).toBe('days');
  });
});
