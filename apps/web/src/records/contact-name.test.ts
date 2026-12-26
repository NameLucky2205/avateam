import { describe, expect, it } from 'vitest';
import { contactDisplayName, isPlaceholderName } from './contact-name';

/**
 * Имя контакта из ника мессенджера (жучки №84, №138, №199): «🧟», «.», «~»,
 * «...». Карточка и список показывали его как имя, человека не узнать и не
 * найти. Такое имя — заглушка: показываем телефон или почту.
 */
describe('isPlaceholderName', () => {
  it.each(['🧟', '.', '...', '~', '-', '🧚‍♀️', '⁣', '', '   ', 'A'])('«%s» — заглушка', (t) => {
    expect(isPlaceholderName(t)).toBe(true);
  });

  it.each(['Иван', 'Елена Петрова', 'ООО «Ромашка»', 'A0001', 'Jo'])('«%s» — настоящее имя', (t) => {
    expect(isPlaceholderName(t)).toBe(false);
  });
});

describe('contactDisplayName', () => {
  it('настоящее имя показывается как есть', () => {
    expect(contactDisplayName({ objectTypeKey: 'contact', title: 'Елена', data: { phone: '7900' } })).toBe('Елена');
  });

  it('вместо заглушки — телефон, потом почта, потом «Без имени»', () => {
    expect(contactDisplayName({ objectTypeKey: 'contact', title: '🧟', data: { phone: '79000000055', email: 'a@b.ru' } }))
      .toBe('Без имени · 79000000055');
    expect(contactDisplayName({ objectTypeKey: 'contact', title: '.', data: { email: 'a@b.ru' } })).toBe('Без имени · a@b.ru');
    expect(contactDisplayName({ objectTypeKey: 'contact', title: '~', data: {} })).toBe('Без имени');
  });

  it('у записей других типов название не трогаем', () => {
    expect(contactDisplayName({ objectTypeKey: 'deal', title: '.', data: { phone: '7' } })).toBe('.');
  });
});
