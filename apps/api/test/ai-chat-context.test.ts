import { describe, expect, it } from 'vitest';
import { boundedHistory } from '../src/ai/chat-context.js';

describe('память разговора для модели', () => {
  it('оставляет последние реплики в пределах общего бюджета', () => {
    const history = Array.from({ length: 20 }, (_, i) => ({
      role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
      content: `${i}:` + 'текст'.repeat(600),
    }));

    const result = boundedHistory(history);
    expect(result.at(-1)?.content).toBe(history.at(-1)?.content);
    expect(result.some((m) => m.content.startsWith('0:'))).toBe(false);
    expect(result.reduce((total, m) => total + m.content.length, 0)).toBeLessThanOrEqual(12_000);
  });

  it('обрезает одну длинную реплику, сохраняя её конец', () => {
    const result = boundedHistory([{ role: 'user', content: 'начало' + 'x'.repeat(8_000) + 'конец' }]);
    expect(result[0]?.content).toMatch(/^…/);
    expect(result[0]?.content).toMatch(/конец$/);
    expect(result[0]?.content.length).toBeLessThanOrEqual(4_001);
  });
});
