import { describe, expect, it } from 'vitest';
import { isBubble, readThreadMode, writeThreadMode } from './mail-chat';

const chat = (ok: boolean) => ({ own: 'текст', hidden: '', chat: ok });

describe('режим «Чат» в ветке писем', () => {
  it('пузырём идёт письмо, которое сервер разрешил, и только в режиме «Чат»', () => {
    expect(isBubble({ id: 1, chat: chat(true) }, 'chat', new Set())).toBe(true);
    expect(isBubble({ id: 1, chat: chat(true) }, 'cards', new Set())).toBe(false);
    expect(isBubble({ id: 1, chat: chat(false) }, 'chat', new Set())).toBe(false);
    expect(isBubble({ id: 1 }, 'chat', new Set())).toBe(false);
  });
  it('«Оригинал» возвращает письму вид карточки', () => {
    expect(isBubble({ id: 1, chat: chat(true) }, 'chat', new Set([1]))).toBe(false);
    expect(isBubble({ id: 2, chat: chat(true) }, 'chat', new Set([1]))).toBe(true);
  });
  it('режим запоминается; закрытое хранилище чтение не ломает', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    expect(readThreadMode(storage)).toBe('cards');
    writeThreadMode('chat', storage);
    expect(readThreadMode(storage)).toBe('chat');
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readThreadMode(broken)).toBe('cards');
    expect(() => writeThreadMode('chat', broken)).not.toThrow();
  });
});
