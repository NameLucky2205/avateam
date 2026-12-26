import { describe, it, expect } from 'vitest';
import { normalizeMailboxAddress } from '../mailbox-address.js';

// Переименование ящика из админки (репорт №14): адрес должен быть настоящим
// почтовым адресом, иначе входящая почта на него никогда не придёт.
describe('normalizeMailboxAddress', () => {
  it('принимает обычный адрес и приводит к нижнему регистру', () => {
    expect(normalizeMailboxAddress('  Ivan.Petrov@Example.com ')).toEqual({ ok: true, address: 'ivan.petrov@example.com' });
  });

  it('отклоняет пустое, без @, с пробелами и кириллицей', () => {
    for (const bad of ['', 'ivan', 'ivan@', '@example.com', 'iv an@example.com', 'иван@example.com', 'ivan@example']) {
      expect(normalizeMailboxAddress(bad).ok).toBe(false);
    }
  });

  it('отклоняет слишком длинный адрес', () => {
    expect(normalizeMailboxAddress(`${'a'.repeat(250)}@example.com`).ok).toBe(false);
  });
});
