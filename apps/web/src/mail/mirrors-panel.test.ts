import { describe, expect, it } from 'vitest';
import { readMirrorsOpen, writeMirrorsOpen, MIRRORS_OPEN_KEY } from './mirrors-panel';

function memoryStorage(seed: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem'> {
  const data = new Map(Object.entries(seed));
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); } };
}

describe('свёрнутый блок «Просмотр ящиков»', () => {
  it('по умолчанию свёрнут — блок нужен редко и занимает место над папками', () => {
    expect(readMirrorsOpen(memoryStorage())).toBe(false);
  });

  it('помнит выбор человека', () => {
    const s = memoryStorage();
    writeMirrorsOpen(s, true);
    expect(s.getItem(MIRRORS_OPEN_KEY)).toBe('1');
    expect(readMirrorsOpen(s)).toBe(true);
    writeMirrorsOpen(s, false);
    expect(readMirrorsOpen(s)).toBe(false);
  });

  it('хранилище недоступно (приватное окно) — свёрнут и без падения', () => {
    const broken = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(readMirrorsOpen(broken)).toBe(false);
    expect(() => writeMirrorsOpen(broken, true)).not.toThrow();
  });
});
