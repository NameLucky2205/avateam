import { describe, expect, it } from 'vitest';
import type { MailThread } from '../api';
import { appendPage, nextPageParams, pageMayContinue } from './mail-page';

const thread = (threadId: string, starred = false, date = '2026-10-16T09:30:00.123Z'): MailThread => ({
  threadId, subject: 's', last: { name: null, email: 'a@x.ru' }, date, count: 1, unread: 0, starred,
  hasAttachments: false, isClient: false, preview: '', folder: 'inbox', contactId: null, contactName: null,
  labelIds: [], messageIds: [1], mailboxEmail: null,
});

// Аудит почты 16.10.2026, M11: «Показать ещё» вместо 100 последних веток.
describe('страницы списка почты', () => {
  it('полная страница — может быть продолжение', () => {
    expect(pageMayContinue(100)).toBe(true);
    expect(pageMayContinue(37)).toBe(false);
  });

  it('курсор ветки — закреплена ли она, дата и ключ последней строки', () => {
    expect(nextPageParams(thread('<a@x.ru>', true))).toEqual({
      cursorPinned: '1', cursorAt: '2026-10-16T09:30:00.123Z', cursorKey: '<a@x.ru>',
    });
  });

  it('плоский список — ключ это id письма', () => {
    expect(nextPageParams(thread('msg:42'))?.cursorKey).toBe('42');
  });

  it('пустой список — продолжать не с чего', () => {
    expect(nextPageParams(undefined)).toBeNull();
  });

  it('страница дописывается без повторов', () => {
    const merged = appendPage([thread('a'), thread('b')], [thread('b'), thread('c')]);
    expect(merged.map((t) => t.threadId)).toEqual(['a', 'b', 'c']);
  });
});
