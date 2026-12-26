// Совместимость Vitest 2 + happy-dom/jsdom с Node 25+.
// В Node 25 глобальный localStorage появляется на globalThis как пустая заглушка
// без методов (если не передан --localstorage-file). Vitest 2 пропускает ключи
// окна, уже существующие на globalThis, поэтому DOM-окружение не подставляет
// свой Storage и тесты падают с «localStorage.getItem is not a function».
// На Node 20/24 в CI DOM-окружение сразу даёт полноценный Storage — ветка ниже
// не срабатывает.

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function ensureStorage(name: 'localStorage' | 'sessionStorage'): void {
  const current = (globalThis as Record<string, unknown>)[name] as Partial<Storage> | undefined;
  if (typeof current?.getItem === 'function' && typeof current?.clear === 'function') return;
  Object.defineProperty(globalThis, name, {
    value: createMemoryStorage(),
    configurable: true,
    writable: true,
    enumerable: true,
  });
}

if (typeof window !== 'undefined') {
  ensureStorage('localStorage');
  ensureStorage('sessionStorage');
  // В happy-dom 21 нет window.confirm, а Vitest 4 запрещает vi.spyOn на undefined.
  if (typeof window.confirm !== 'function') {
    window.confirm = () => false;
  }
}
