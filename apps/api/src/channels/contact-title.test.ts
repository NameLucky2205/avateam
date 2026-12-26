import { describe, expect, it } from 'vitest';
import { contactTitle } from './inbound.js';

describe('имя нового контакта из мессенджера (жучок №138)', () => {
  it('ник из значков и эмодзи — не имя: берётся телефон, почта или @ник', () => {
    expect(contactTitle({ name: '🥥', phone: '+79991234567' })).toBe('+79991234567');
    expect(contactTitle({ name: '훽', handle: '@coconut' })).toBe('@coconut');
    expect(contactTitle({ name: '.', email: 'a@b.ru' })).toBe('a@b.ru');
    expect(contactTitle({ name: '~' })).toBe('Контакт');
    expect(contactTitle({ name: '⁣' })).toBe('Контакт');
  });

  it('обычное имя, имя с эмодзи и короткое имя остаются', () => {
    expect(contactTitle({ name: 'Ольга 🌸', phone: '+79991234567' })).toBe('Ольга 🌸');
    expect(contactTitle({ name: 'Ян' })).toBe('Ян');
    expect(contactTitle({ name: '  Иван Петров ' })).toBe('Иван Петров');
  });
});
