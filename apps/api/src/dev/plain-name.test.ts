import { describe, expect, it } from 'vitest';
import { plainName } from './plain-name.js';

describe('название без эмодзи', () => {
  it('эмодзи убирает, слова оставляет', () => expect(plainName('Релиз 3.2.0 ✅')).toBe('Релиз 3.2.0'));
  it('из одних эмодзи — понятный отказ', () => {
    expect(() => plainName('🙀')).toThrow('Название — словами');
  });
});
