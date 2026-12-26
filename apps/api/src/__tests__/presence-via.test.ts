import { describe, expect, it } from 'vitest';
import { PRESENCE_WINDOW_MINUTES, presenceVia } from '../user-activity.js';

describe('presenceVia: откуда человек «в сети»', () => {
  it('окно присутствия — 5 минут для всех', () => {
    expect(PRESENCE_WINDOW_MINUTES).toBe(5);
  });
  it('вкладка важнее API; только API — «api»; ничего — null', () => {
    expect(presenceVia(true, true)).toBe('browser');
    expect(presenceVia(true, false)).toBe('browser');
    expect(presenceVia(false, true)).toBe('api');
    expect(presenceVia(false, false)).toBeNull();
  });
});
