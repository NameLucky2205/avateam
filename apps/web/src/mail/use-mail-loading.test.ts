import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailStore } from './use-mail';
import type { MailThread } from '../api';

vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { authHeader: () => ({}), clearAuth: vi.fn(), token: ref('session-a'), currentUser: ref({ id: 1 }) };
});
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('./unread-badge', () => ({ setMailUnread: vi.fn() }));

const row: MailThread = {
  threadId: 'letter', subject: 'Сохранённое письмо', last: { name: 'Отправитель', email: 'sender@example.test' },
  date: '2026-10-01T01:00:00Z', count: 1, unread: 1, starred: false,
  hasAttachments: false, isClient: false, preview: 'Текст', folder: 'inbox',
  contactId: null, contactName: null, labelIds: [], messageIds: [1], mailboxEmail: null,
};

const fetchMock = vi.fn<typeof fetch>();
let store: MailStore;
let hanging: Set<string>;
let signals: AbortSignal[];

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  hanging = new Set();
  signals = [];
  const { DEFAULT_MAIL_SETTINGS } = await import('./use-mail-settings');
  fetchMock.mockReset().mockImplementation(async (input, init) => {
    const path = String(input).split('?')[0]!;
    if (hanging.has(path)) {
      const signal = init!.signal!;
      signals.push(signal);
      return new Promise((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    const data = path === '/api/mail/settings' ? DEFAULT_MAIL_SETTINGS
      : path === '/api/mail/threads' ? [row]
      : path === '/api/mail/account-stats' ? { all: { unread: 1 }, accounts: [] }
      : path === '/api/mail/category-counts' ? {}
      : path === '/api/mail/check' ? { inserted: 0, checked: 1, errors: [] }
      : [];
    return new Response(JSON.stringify(data));
  });
  vi.stubGlobal('fetch', fetchMock);
  store = (await import('./use-mail')).useMail();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('mail loading through the real request wrapper', () => {
  it('exits a hanging initial load and recovers by reloading the list without IMAP', async () => {
    hanging.add('/api/mail/threads');
    const pending = store.loadThreads();
    expect(store.listLoading.value).toBe(true);
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(signals[0]?.aborted).toBe(true);
    expect(store.listLoading.value).toBe(false);
    expect(store.listError.value).toContain('Повторите загрузку');

    hanging.clear();
    await store.loadThreads();
    expect(store.threads.value).toEqual([row]);
    expect(store.listError.value).toBe('');
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/mail/check')).toBe(false);
  });

  it('loads messages with defaults after a hanging settings request times out', async () => {
    hanging.add('/api/mail/settings');
    const pending = store.init();
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(signals[0]?.aborted).toBe(true);
    expect(store.threads.value).toEqual([row]);
    expect(store.listLoading.value).toBe(false);
  });

  it('retains mail and unlocks checking when both IMAP and sidebar reads hang', async () => {
    await store.loadThreads();
    hanging = new Set(['/api/mail/check', '/api/mail/folders', '/api/mail/mailboxes', '/api/mail/account-stats']);
    const pending = store.checkMail();
    expect(store.threads.value).toEqual([row]);
    expect(store.listLoading.value).toBe(false);
    await vi.advanceTimersByTimeAsync(90_000);
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(store.checkLoading.value).toBe(false);
    expect(store.listLoading.value).toBe(false);
    expect(store.threads.value).toEqual([row]);
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/mail/check')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });
});
