import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword } from './password.js';

// Юнит-тесты KDF паролей (scrypt). Чистая криптография — без БД. Каждый хеш
// самодостаточен (параметры + соль внутри строки), поэтому проверка детерминирована.

describe('password: hashPassword/verifyPassword', () => {
  it('roundtrip: verify возвращает true для верного пароля', async () => {
    // Arrange
    const plain = 'S3cret-Пароль!';
    // Act
    const hash = await hashPassword(plain);
    // Assert
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword(plain, hash)).toBe(true);
  });

  it('неверный пароль → false', async () => {
    const hash = await hashPassword('correct horse');
    expect(await verifyPassword('wrong horse', hash)).toBe(false);
  });

  it('случайная соль: два хеша одного пароля различаются, но оба валидны', async () => {
    const a = await hashPassword('same-password');
    const b = await hashPassword('same-password');
    expect(a).not.toBe(b); // разная соль → разный хеш
    expect(await verifyPassword('same-password', a)).toBe(true);
    expect(await verifyPassword('same-password', b)).toBe(true);
  });

  it('мусорный/пустой/чужой формат хеша → false, без исключения', async () => {
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await verifyPassword('x', undefined)).toBe(false);
    expect(await verifyPassword('x', '')).toBe(false);
    expect(await verifyPassword('x', 'plaintext')).toBe(false);
    expect(await verifyPassword('x', 'bcrypt$foo$bar')).toBe(false); // чужой алгоритм
    expect(await verifyPassword('x', 'scrypt$16384$8$1$onlyfive')).toBe(false); // 5 частей
    expect(await verifyPassword('x', 'scrypt$16384$8$1$zz$zz')).toBe(false); // невалидный hex → пустой буфер
  });

  it('подделка хеша (изменён последний символ) → false', async () => {
    const hash = await hashPassword('tamper-me');
    const tampered = hash.slice(0, -1) + (hash.endsWith('a') ? 'b' : 'a');
    expect(await verifyPassword('tamper-me', tampered)).toBe(false);
  });
});
