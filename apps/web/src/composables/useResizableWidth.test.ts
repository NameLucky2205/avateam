import { afterEach, describe, expect, it, vi } from 'vitest';
import { clampWidth, parseWidth, useResizableWidth, type PanelWidthSpec } from './useResizableWidth';

const SPEC: PanelWidthSpec = { key: 'test:width', min: 240, max: 560, fallback: 288 };

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => { data.delete(k); },
    setItem: (k, v) => { data.set(k, String(v)); },
  };
}

function key(k: string): KeyboardEvent {
  return { key: k, preventDefault: vi.fn() } as unknown as KeyboardEvent;
}

afterEach(() => vi.unstubAllGlobals());

describe('ширина панели', () => {
  it('держится в пределах', () => {
    expect(clampWidth(SPEC, 10)).toBe(240);
    expect(clampWidth(SPEC, 9000)).toBe(560);
    expect(clampWidth(SPEC, 300.4)).toBe(300);
  });

  it('мусор в хранилище даёт ширину по умолчанию', () => {
    expect(parseWidth(SPEC, null)).toBe(288);
    expect(parseWidth(SPEC, 'abc')).toBe(288);
    expect(parseWidth(SPEC, '400')).toBe(400);
  });

  it('читает сохранённую ширину и запоминает новую', () => {
    const storage = memoryStorage({ 'test:width': '350' });
    vi.stubGlobal('localStorage', storage);
    const panel = useResizableWidth(SPEC, 'left');
    expect(panel.width.value).toBe(350);
    panel.onKey(key('ArrowLeft'));
    expect(panel.width.value).toBe(366);
    expect(storage.getItem('test:width')).toBe('366');
  });

  it('у правой панели стрелка влево расширяет, у левой — сужает', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    const right = useResizableWidth(SPEC, 'left');
    const left = useResizableWidth({ ...SPEC, key: 'other' }, 'right');
    right.onKey(key('ArrowLeft'));
    left.onKey(key('ArrowLeft'));
    expect(right.width.value).toBe(304);
    expect(left.width.value).toBe(272);
  });

  it('Home и двойной щелчок возвращают ширину по умолчанию', () => {
    vi.stubGlobal('localStorage', memoryStorage({ 'test:width': '500' }));
    const panel = useResizableWidth(SPEC, 'left');
    panel.onKey(key('Home'));
    expect(panel.width.value).toBe(288);
    panel.onKey(key('ArrowLeft'));
    panel.reset();
    expect(panel.width.value).toBe(288);
  });

  it('без localStorage работает с шириной по умолчанию', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    const panel = useResizableWidth(SPEC, 'left');
    expect(panel.width.value).toBe(288);
    expect(() => panel.reset()).not.toThrow();
  });
});
