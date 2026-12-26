import { describe, expect, it } from 'vitest';
import { loginUnfitForMailbox, suggestMailbox } from './mailbox-suggest';

describe('адрес ящика из логина (жучок №234)', () => {
  it('обычный логин становится адресом', () => {
    expect(suggestMailbox(' Ivan.Petrov ', 'avateam.ru')).toBe('ivan.petrov@avateam.ru');
    expect(loginUnfitForMailbox('ivan')).toBe(false);
  });
  it('логин-почта и кириллица в адрес не подставляются', () => {
    expect(suggestMailbox('external@mail.example.com', 'avateam.ru')).toBe('');
    expect(suggestMailbox('иван', 'avateam.ru')).toBe('');
    expect(loginUnfitForMailbox('external@mail.example.com')).toBe(true);
    expect(loginUnfitForMailbox('')).toBe(false);
  });
});
