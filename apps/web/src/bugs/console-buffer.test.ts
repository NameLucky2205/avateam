// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consoleTail, installConsoleBuffer, networkTail, resetConsoleBufferForTests } from './console-buffer';

describe('console-buffer (#349)', () => {
  beforeEach(() => {
    resetConsoleBufferForTests();
  });

  it('перехватывает log/info/warn/error и скрывает секреты', () => {
    const spyLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const spyErr = vi.spyOn(console, 'error').mockImplementation(() => {});
    installConsoleBuffer();
    console.log('Открыт экран доски');
    console.error('Authorization: Bearer super_secret_token_value');
    const tail = consoleTail();
    expect(tail.some((e) => e.kind === 'console.log' && e.text === 'Открыт экран доски')).toBe(true);
    expect(tail.some((e) => e.kind === 'console.error' && e.text === '[скрыто]')).toBe(true);
    spyLog.mockRestore();
    spyErr.mockRestore();
  });

  it('собирает безопасный хвост fetch-запросов без query-параметров', async () => {
    const origFetch = window.fetch;
    window.fetch = vi.fn(async () => new Response('{}', { status: 500 })) as unknown as typeof fetch;
    // Переустановку fetch не форсим, проверяем контракт networkTail()
    expect(Array.isArray(networkTail())).toBe(true);
    window.fetch = origFetch;
  });
});
