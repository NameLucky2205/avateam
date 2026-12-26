import { describe, expect, it } from 'vitest';
import type { MailThreadNote } from '../api';
import { notesByMessage, threadKeyOf } from './thread-notes';

const note = (id: number, createdAt: string): MailThreadNote => ({ id, authorId: 5, authorName: 'Анна', body: `заметка ${id}`, createdAt, mine: true });
const messages = [
  { id: 1, date: '2026-11-20T10:00:00Z', threadId: '<root@x>' },
  { id: 2, date: '2026-11-21T10:00:00Z', threadId: '<root@x>' },
];

describe('заметки команды в переписке', () => {
  it('ключ ветки — thread_id, у письма без ветки — «single:<id>», у пустой переписки ключа нет', () => {
    expect(threadKeyOf(messages)).toBe('<root@x>');
    expect(threadKeyOf([{ id: 7, threadId: null }])).toBe('single:7');
    expect(threadKeyOf([])).toBeNull();
  });

  it('заметка встаёт после последнего письма, пришедшего не позже неё', () => {
    const placed = notesByMessage(messages, [
      note(1, '2026-11-20T12:00:00Z'), note(2, '2026-11-22T09:00:00Z'), note(3, '2026-11-20T13:00:00Z'),
    ]);
    expect(placed.get(1)?.map((n) => n.id)).toEqual([1, 3]);
    expect(placed.get(2)?.map((n) => n.id)).toEqual([2]);
  });

  it('заметка раньше первого письма показывается над перепиской', () => {
    expect(notesByMessage(messages, [note(9, '2026-11-19T09:00:00Z')]).get(0)?.map((n) => n.id)).toEqual([9]);
  });
});
