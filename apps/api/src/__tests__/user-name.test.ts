import { describe, expect, it } from 'vitest';
import { distinctSurname, personDisplayName } from '../user-name.js';

/**
 * Имя-повтор (жучок №234): у пользователя с логином-почтой и имя, и фамилия
 * стали его адресом, и подпись везде выходила «a@b.c a@b.c».
 */
describe('distinctSurname', () => {
  const EMAIL = 'external@mail.example.com';

  it('фамилия, повторяющая имя, почту или логин-почту, не сохраняется', () => {
    expect(distinctSurname(EMAIL, EMAIL, EMAIL, EMAIL)).toBe('');
    expect(distinctSurname('Иван', ' иван ')).toBe('');
    expect(distinctSurname('Иван', EMAIL.toUpperCase(), 'ivan', EMAIL)).toBe('');
    expect(distinctSurname('Иван', EMAIL, EMAIL, null)).toBe('');
  });

  it('настоящая фамилия остаётся — в том числе латинская, совпавшая с обычным логином', () => {
    expect(distinctSurname('Иван', ' Петров ', 'ivan', 'ivan@x.ru')).toBe('Петров');
    expect(distinctSurname('Ivan', 'Petrov', 'petrov', null)).toBe('Petrov');
    expect(distinctSurname('Иван', '', 'ivan')).toBe('');
    expect(distinctSurname('Иван', null)).toBe('');
  });
});

describe('personDisplayName', () => {
  it('одинаковые имя и фамилия не склеиваются', () => {
    expect(personDisplayName('external@mail.example.com', 'external@mail.example.com')).toBe('external@mail.example.com');
  });
  it('обычный случай и пустота', () => {
    expect(personDisplayName(' Иван ', ' Петров ')).toBe('Иван Петров');
    expect(personDisplayName('', 'Петров')).toBe('Петров');
    expect(personDisplayName('', '')).toBeNull();
    expect(personDisplayName(null, undefined)).toBeNull();
  });
});
