import { describe, it, expect } from 'vitest';
import { containsPattern, escapeLike, prefixPattern } from '../sql-like.js';

// Жучок №186: поиск «%» в списке задач возвращал все задачи.
describe('шаблоны LIKE из пользовательского ввода', () => {
  it('% и _ ищутся буквально, обратная косая — тоже', () => {
    expect(escapeLike('100%')).toBe('100\\%');
    expect(escapeLike('a_b')).toBe('a\\_b');
    expect(escapeLike('C:\\dir')).toBe('C:\\\\dir');
  });
  it('обычный текст не меняется', () => {
    expect(escapeLike('Оттестировать')).toBe('Оттестировать');
  });
  it('содержит и начинается с', () => {
    expect(containsPattern('%')).toBe('%\\%%');
    expect(prefixPattern('_x')).toBe('\\_x%');
  });
});
