import { describe, it, expect } from 'vitest';
import { encryptSecret, decryptSecret, isEncrypted } from './crypto.js';

// Юнит-тесты симметричного шифрования секретов (AES-256-GCM). Чистые функции без БД.
// Ключ берётся из детерминированного dev-фолбэка (APP_ENCRYPTION_KEY в тестах не задан).

describe('crypto: encryptSecret/decryptSecret', () => {
  it('roundtrip: расшифровка возвращает исходный секрет', () => {
    // Arrange
    const plain = 'smtp-пароль-🔐-123';
    // Act
    const enc = encryptSecret(plain);
    // Assert
    expect(enc.startsWith('enc:v1:')).toBe(true);
    expect(isEncrypted(enc)).toBe(true);
    expect(enc).not.toContain(plain); // шифртекст не содержит открытый текст
    expect(decryptSecret(enc)).toBe(plain);
  });

  it('легаси-плейнтекст (без префикса enc:v1:) возвращается как есть', () => {
    expect(isEncrypted('just-plaintext')).toBe(false);
    expect(decryptSecret('just-plaintext')).toBe('just-plaintext');
  });

  it('пустая строка → пустая (и при шифровании, и при расшифровке)', () => {
    expect(encryptSecret('')).toBe('');
    expect(decryptSecret('')).toBe('');
  });

  it('случайный IV: каждое шифрование даёт разный шифртекст при том же plaintext', () => {
    const a = encryptSecret('same');
    const b = encryptSecret('same');
    expect(a).not.toBe(b);
    expect(decryptSecret(a)).toBe('same');
    expect(decryptSecret(b)).toBe('same');
  });
});
