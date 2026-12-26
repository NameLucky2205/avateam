import { describe, expect, it } from 'vitest';
import type { MailThread } from '../api';
import { applyThreadView, type MailSortBy } from './mail-sort';
import { CATEGORY_LABELS, SHELF_LABELS } from './mail-filters';

const filters = { unreadOnly: false, realOnly: false, withAttachments: false, starredOnly: false };

function thread(id: string, isClient: boolean, date: string, unread = 0, starred = false): MailThread {
  return {
    threadId: id, subject: id, last: { name: id, email: `${id}@example.org` },
    date, count: 1, unread, starred, hasAttachments: false, isClient,
    preview: '', folder: 'inbox', contactId: null, contactName: null,
    labelIds: [], messageIds: [], mailboxEmail: null,
  };
}

// 01.12.2026: клиентские переписки стояли выше всего и копились с августа —
// 32 ветки закрывали свежую почту, и казалось, что письма не приходят.
// Теперь сверху только то, что человек закрепил звездой; клиенты — на своей полке.
describe('порядок во «Входящих»', () => {
  it('клиентская переписка не обгоняет свежую почту', () => {
    const client = thread('client', true, '2026-09-01T00:00:00Z');
    const fresh = thread('fresh', false, '2026-12-01T07:26:00Z', 1);
    expect(applyThreadView([client, fresh], filters, 'date_desc', null).map((t) => t.threadId))
      .toEqual(['fresh', 'client']);
  });

  it('закреплённая звездой переписка стоит выше при любой сортировке', () => {
    const pinned = thread('pinned', false, '2026-09-01T00:00:00Z', 0, true);
    const other = thread('other', true, '2026-12-01T00:00:00Z', 1);
    for (const sort of ['date_desc', 'date_asc', 'sender', 'subject', 'unread_first'] as MailSortBy[]) {
      expect(applyThreadView([other, pinned], filters, sort, null)[0]?.threadId).toBe('pinned');
    }
  });

  it('внутри закреплённых — тоже по дате, новые первыми', () => {
    const old = thread('old', false, '2026-09-01T00:00:00Z', 0, true);
    const fresh = thread('fresh', true, '2026-11-24T00:00:00Z', 0, true);
    expect(applyThreadView([old, fresh], filters, 'date_desc', null).map((t) => t.threadId))
      .toEqual(['fresh', 'old']);
  });

  it('показывает встроенную полку первой, но не предлагает её как цель ручного правила', () => {
    expect(SHELF_LABELS[0]).toEqual({ value: 'clients', label: 'Клиенты' });
    expect(SHELF_LABELS[1]?.value).toBe('personal');
    expect(CATEGORY_LABELS.map((c) => c.value)).not.toContain('clients');
  });
});
