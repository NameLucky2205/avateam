import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailMessageDetail, MailThread } from '../api';
import type { MailStore } from './use-mail';

vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { token: ref('session-a'), currentUser: ref({ id: 1 }) };
});

const { mail, toast } = vi.hoisted(() => ({
  mail: {
    batch: vi.fn(),
    get: vi.fn(),
    list: vi.fn(),
    check: vi.fn(),
    threads: vi.fn(),
    folders: vi.fn(),
    categoryCounts: vi.fn(),
    mailboxes: vi.fn(),
    accountStats: vi.fn(),
    settings: vi.fn(),
    filters: vi.fn(),
    labels: vi.fn(),
    thread: vi.fn(),
  },
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

vi.mock('../api', () => ({ api: { mail } }));
vi.mock('@/components/ui/sonner', () => ({ toast }));
vi.mock('./unread-badge', () => ({ setMailUnread: vi.fn() }));

type CheckResult = { inserted: number; checked: number; errors: string[] };
const checked: CheckResult = { inserted: 0, checked: 1, errors: [] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

function thread(id: string, subject = 'Загруженное письмо'): MailThread {
  return {
    threadId: id, subject, last: { name: 'Отправитель', email: 'sender@example.test' },
    date: '2026-10-01T01:00:00Z', count: 1, unread: 1, starred: false,
    hasAttachments: false, isClient: false, preview: 'Текст письма', folder: 'inbox',
    contactId: null, contactName: null, labelIds: [], messageIds: [1], mailboxEmail: null,
  };
}

function message(): MailMessageDetail {
  return {
    id: 1, threadId: 'existing', folder: 'inbox', direction: 'in', brand: null,
    from: { name: 'Отправитель', email: 'sender@example.test' }, to: [], cc: [],
    subject: 'Загруженное письмо', preview: 'Текст письма', date: '2026-10-01T01:00:00Z',
    unread: false, starred: false, hasAttachments: false, isClient: false,
    contactId: null, contactName: null, labelIds: [], mailboxEmail: null,
    bodyText: 'Открытое письмо', bodyHtml: null, attachments: [],
  };
}

let store: MailStore;

beforeEach(async () => {
  vi.resetModules();
  const auth = await import('../auth');
  auth.token.value = 'session-a';
  for (const mock of [...Object.values(mail), ...Object.values(toast)]) mock.mockReset();
  mail.check.mockResolvedValue(checked);
  mail.threads.mockResolvedValue([thread('existing')]);
  mail.folders.mockResolvedValue([]);
  mail.categoryCounts.mockResolvedValue({});
  mail.mailboxes.mockResolvedValue([]);
  mail.accountStats.mockResolvedValue({ all: { unread: 1 }, accounts: [] });
  mail.filters.mockResolvedValue([]);
  mail.labels.mockResolvedValue([]);
  store = (await import('./use-mail')).useMail();
  // Seed through the real loader so retained data belongs to a known folder/filter scope.
  await store.loadThreads();
});

function openAndSelectExisting(): void {
  store.activeThreadId.value = 'existing';
  store.threadMessages.value = [message()];
  store.toggleThreadSelected('existing');
}

describe('выбор переписки при параллельных действиях', () => {
  it('первичная загрузка плоского списка не отменяет переход к письму из CRM', async () => {
    const { DEFAULT_MAIL_SETTINGS } = await import('./use-mail-settings');
    mail.settings.mockResolvedValueOnce({ ...DEFAULT_MAIL_SETTINGS, threadView: false, readingPane: 'off' });
    mail.list.mockResolvedValue([message()]);
    const pending = deferred<MailMessageDetail>();
    mail.get.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(message());
    const opening = store.openMessageById(1);
    await store.init();
    pending.resolve(message()); await opening;
    expect(store.activeThreadId.value).toBe('msg:1');
    expect(store.linkedReaderId.value).toBe('msg:1');
    expect(mail.thread).not.toHaveBeenCalled();
    expect(store.threadMessages.value).toEqual([message()]);
    expect(mail.settings).toHaveBeenCalledTimes(1);
  });

  it('клавиатура выделяет соседнюю переписку и без панели чтения', async () => {
    const { useMailSettings } = await import('./use-mail-settings');
    useMailSettings().settings.value.readingPane = 'off';
    openAndSelectExisting();
    mail.threads.mockResolvedValueOnce([thread('neighbor')]);
    mail.thread.mockResolvedValueOnce([{ ...message(), threadId: 'neighbor' }]);
    await store.onArchiveThread('keyboard');
    expect(store.activeThreadId.value).toBe('neighbor');
    expect(mail.thread).toHaveBeenCalledTimes(1);
  });

  it.each(['письмо', 'папка'])('открытие из контакта не заменяет выбранную позже переписку, пока загружается %s', async delay => {
    const { DEFAULT_MAIL_SETTINGS } = await import('./use-mail-settings');
    mail.settings.mockResolvedValueOnce(DEFAULT_MAIL_SETTINGS);
    const loading = deferred<MailMessageDetail>();
    const list = deferred<MailThread[]>();
    mail.get.mockReturnValueOnce(loading.promise);
    mail.threads.mockReturnValueOnce(list.promise);
    mail.thread.mockImplementation(async (id: string) => [{ ...message(), threadId: id }]);
    const opening = store.openMessageById(1, { reply: true });
    if (delay === 'папка') {
      loading.resolve(message()); await vi.waitFor(() => expect(mail.threads).toHaveBeenCalledTimes(2));
    }
    await store.openThread('chosen');
    loading.resolve(message());
    list.resolve([thread('existing'), thread('chosen')]);
    await opening;
    expect(store.activeThreadId.value).toBe('chosen');
    expect(store.rightPane.value.kind).toBe('reader');
    expect(mail.thread).toHaveBeenCalledTimes(1);
  });

  it.each(['архив', 'список'])('не подменяет новую ветку, пока загружается %s', async delay => {
    openAndSelectExisting();
    const batch = deferred<void>();
    const list = deferred<MailThread[]>();
    mail.batch.mockReturnValueOnce(batch.promise);
    mail.threads.mockReturnValueOnce(list.promise);
    mail.thread.mockImplementation(async (id: string) => [{ ...message(), threadId: id }]);
    const archiving = store.onArchiveThread('keyboard');
    if (delay === 'список') {
      batch.resolve();
      await flushPromises();
      expect(store.activeThreadId.value).toBeNull();
    }
    await store.openThread('chosen');
    batch.resolve();
    list.resolve([thread('neighbor'), thread('chosen')]);
    await archiving;
    expect(store.activeThreadId.value).toBe('chosen');
    expect(store.threadMessages.value[0]?.threadId).toBe('chosen');
    expect(mail.thread).toHaveBeenCalledTimes(1);
    expect(store.threads.value[0]?.threadId).toBe('neighbor');
  });

  it('выбирает соседнее письмо, если выбор не менялся', async () => {
    openAndSelectExisting();
    mail.threads.mockResolvedValueOnce([thread('neighbor')]);
    mail.thread.mockResolvedValueOnce([{ ...message(), threadId: 'neighbor' }]);
    await store.onArchiveThread();
    expect(store.activeThreadId.value).toBe('neighbor');
  });
});

describe('checking mail in the background', () => {
  it('keeps loaded rows, the open reader and selection throughout sync and refresh', async () => {
    openAndSelectExisting();
    const sync = deferred<CheckResult>();
    const refresh = deferred<MailThread[]>();
    mail.check.mockReturnValueOnce(sync.promise);
    mail.threads.mockReturnValueOnce(refresh.promise);

    const pending = store.checkMail();
    expect(store.checkLoading.value).toBe(true);
    expect(store.listLoading.value).toBe(false);
    expect(store.threads.value).toEqual([thread('existing')]);
    expect(store.activeThreadId.value).toBe('existing');
    expect(store.selected.value?.bodyText).toBe('Открытое письмо');
    expect(store.rightPane.value.kind).toBe('reader');
    expect(store.isThreadSelected('existing')).toBe(true);

    await store.checkMail();
    expect(mail.check).toHaveBeenCalledTimes(1);
    sync.resolve(checked);
    await flushPromises();
    expect(mail.threads).toHaveBeenCalledTimes(2);
    expect(store.checkLoading.value).toBe(true);
    expect(store.listLoading.value).toBe(false);
    expect(store.threads.value).toEqual([thread('existing')]);
    await store.checkMail();
    expect(mail.check).toHaveBeenCalledTimes(1);

    refresh.resolve([thread('existing'), thread('new', 'Новое письмо')]);
    await pending;
    expect(store.checkLoading.value).toBe(false);
    expect(store.threads.value.map((row) => row.threadId)).toEqual(['existing', 'new']);
    expect(store.activeThreadId.value).toBe('existing');
    expect(store.threadMessages.value).toEqual([message()]);
    expect(store.isThreadSelected('existing')).toBe(true);
  });

  it('retains the current rows and reader if the refresh after sync fails', async () => {
    openAndSelectExisting();
    const refresh = deferred<MailThread[]>();
    mail.threads.mockReturnValueOnce(refresh.promise);
    const pending = store.checkMail();
    await flushPromises();
    refresh.reject(new Error('Список временно недоступен'));
    await pending;

    expect(store.threads.value).toEqual([thread('existing')]);
    expect(store.selected.value?.bodyText).toBe('Открытое письмо');
    expect(store.isThreadSelected('existing')).toBe(true);
    expect(store.listError.value).toBe('Список временно недоступен');
    expect(store.checkLoading.value).toBe(false);
    expect(store.listLoading.value).toBe(false);
  });

  it('reports a failed sync, refreshes the existing list and permits a later check', async () => {
    mail.check.mockRejectedValueOnce(new Error('IMAP временно недоступен'));
    await store.checkMail();

    expect(toast.error).toHaveBeenCalledWith('IMAP временно недоступен');
    expect(mail.threads).toHaveBeenCalledTimes(2);
    expect(store.threads.value).toEqual([thread('existing')]);
    expect(store.checkLoading.value).toBe(false);
    expect(store.listLoading.value).toBe(false);
    await store.checkMail();
    expect(mail.check).toHaveBeenCalledTimes(2);
  });

  it('keeps a foreground loading indicator when sync finishes during a list request', async () => {
    const sync = deferred<CheckResult>();
    const foreground = deferred<MailThread[]>();
    const refresh = deferred<MailThread[]>();
    mail.check.mockReturnValueOnce(sync.promise);
    const checking = store.checkMail();
    mail.threads.mockReturnValueOnce(foreground.promise).mockReturnValueOnce(refresh.promise);
    const loading = store.loadThreads();
    expect(store.listLoading.value).toBe(true);

    sync.resolve(checked);
    await flushPromises();
    expect(store.listLoading.value).toBe(true);
    foreground.resolve([thread('stale')]);
    await loading;
    expect(store.listLoading.value).toBe(true);
    expect(store.threads.value).toEqual([thread('existing')]);

    refresh.resolve([thread('fresh')]);
    await checking;
    expect(store.listLoading.value).toBe(false);
    expect(store.threads.value.map((row) => row.threadId)).toEqual(['fresh']);
  });

  it('does not let an older background refresh finish a newer search request', async () => {
    const refresh = deferred<MailThread[]>();
    const search = deferred<MailThread[]>();
    mail.threads.mockReturnValueOnce(refresh.promise).mockReturnValueOnce(search.promise);
    const checking = store.checkMail();
    await flushPromises();
    const searching = store.onSearch('новый запрос');
    expect(store.listLoading.value).toBe(true);

    refresh.resolve([thread('stale')]);
    await checking;
    expect(store.checkLoading.value).toBe(false);
    expect(store.listLoading.value).toBe(true);
    expect(store.threads.value).toEqual([]);

    search.resolve([thread('search-result')]);
    await searching;
    expect(store.listLoading.value).toBe(false);
    expect(store.threads.value.map((row) => row.threadId)).toEqual(['search-result']);
  });

  it('does not retain rows from an old folder when a newer background request fails', async () => {
    const sync = deferred<CheckResult>();
    const navigation = deferred<MailThread[]>();
    const refresh = deferred<MailThread[]>();
    mail.check.mockReturnValueOnce(sync.promise);
    const checking = store.checkMail();
    mail.threads.mockReturnValueOnce(navigation.promise).mockReturnValueOnce(refresh.promise);
    const navigating = store.selectFolder('archive');

    sync.resolve(checked);
    await flushPromises();
    refresh.reject(new Error('Архив недоступен'));
    await checking;
    expect(store.activeFolder.value).toBe('archive');
    expect(store.threads.value).toEqual([]);
    expect(store.listError.value).toBe('Архив недоступен');
    navigation.resolve([thread('stale-inbox')]);
    await navigating;
    expect(store.threads.value).toEqual([]);
  });

  it('clears unrelated old rows when ordinary folder navigation fails', async () => {
    openAndSelectExisting();
    mail.threads.mockRejectedValueOnce(new Error('Архив недоступен'));
    await store.selectFolder('archive');

    expect(store.activeFolder.value).toBe('archive');
    expect(store.threads.value).toEqual([]);
    expect(store.listError.value).toBe('Архив недоступен');
    expect(store.activeThreadId.value).toBeNull();
    expect(store.threadMessages.value).toEqual([]);
    expect(store.selectionCount.value).toBe(0);
    expect(store.listLoading.value).toBe(false);
  });

  it('retains loaded rows on a same-scope foreground failure and recovers with a list-only retry', async () => {
    mail.threads.mockRejectedValueOnce(new Error('Почта долго не отвечает. Повторите загрузку.'));
    await store.loadThreads();
    expect(store.threads.value).toEqual([thread('existing')]);
    expect(store.listLoading.value).toBe(false);
    expect(store.listError.value).toContain('Повторите загрузку');
    mail.threads.mockResolvedValueOnce([thread('fresh')]);
    await store.loadThreads();
    expect(store.threads.value).toEqual([thread('fresh')]);
    expect(store.listError.value).toBe('');
    expect(mail.check).not.toHaveBeenCalled();
  });

  it('cancels an older list when switching scope without reporting its cancellation', async () => {
    let signal!: AbortSignal;
    mail.threads.mockImplementationOnce((_folder, _query, _account, _conditions, requestSignal) => {
      signal = requestSignal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    });
    const old = store.loadThreads();
    const next = store.selectFolder('archive');
    expect(signal.aborted).toBe(true);
    expect(store.threads.value).toEqual([]);
    await Promise.all([old, next]);
    expect(store.listError.value).toBe('');
    expect(store.listLoading.value).toBe(false);
  });

  it('continues with default settings after the settings request times out', async () => {
    mail.settings.mockRejectedValueOnce(new Error('Почта долго не отвечает. Повторите загрузку.'));
    await store.init();
    expect(mail.threads).toHaveBeenCalledTimes(2);
    expect(store.threads.value).toEqual([thread('existing')]);
    expect(store.listLoading.value).toBe(false);
  });

  it('unlocks checking after timed out sidebars without removing successfully refreshed mail', async () => {
    mail.folders.mockRejectedValueOnce(new Error('Почта долго не отвечает'));
    mail.mailboxes.mockRejectedValueOnce(new Error('Почта долго не отвечает'));
    mail.threads.mockResolvedValueOnce([thread('fresh')]);
    await store.checkMail();
    expect(store.checkLoading.value).toBe(false);
    expect(store.listLoading.value).toBe(false);
    expect(store.threads.value).toEqual([thread('fresh')]);
    await store.checkMail();
    expect(mail.check).toHaveBeenCalledTimes(2);
  });

  it('clears prior-session rows, reader and selection before a new user load fails', async () => {
    openAndSelectExisting();
    const previous = deferred<MailThread[]>();
    mail.threads.mockReturnValueOnce(previous.promise);
    const oldRequest = store.loadThreads();
    const auth = await import('../auth');
    auth.token.value = 'session-b';
    expect(store.threads.value).toEqual([]);
    expect(store.threadMessages.value).toEqual([]);
    expect(store.activeThreadId.value).toBeNull();
    expect(store.selectionCount.value).toBe(0);
    mail.threads.mockRejectedValueOnce(new Error('Почта долго не отвечает'));
    await store.loadThreads();
    previous.resolve([thread('previous-user')]);
    await oldRequest;
    expect(store.threads.value).toEqual([]);
    expect(store.listError.value).toBe('Почта долго не отвечает');
  });

  it('ignores an old session check result without unlocking the new session check', async () => {
    const oldSync = deferred<CheckResult>();
    const nextSync = deferred<CheckResult>();
    mail.check.mockReturnValueOnce(oldSync.promise).mockReturnValueOnce(nextSync.promise);
    const oldCheck = store.checkMail();
    const auth = await import('../auth');
    auth.token.value = 'session-b';
    const nextCheck = store.checkMail();
    oldSync.resolve({ inserted: 99, checked: 1, errors: [] });
    await oldCheck;
    expect(store.checkLoading.value).toBe(true);
    expect(mail.threads).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    nextSync.resolve(checked);
    await nextCheck;
    expect(store.checkLoading.value).toBe(false);
    expect(mail.threads).toHaveBeenCalledTimes(2);
  });

  it('does not reopen an old reader when its response arrives after logout', async () => {
    const branch = deferred<MailMessageDetail[]>();
    mail.thread.mockReturnValueOnce(branch.promise);
    const reading = store.openThread('existing');
    const auth = await import('../auth');
    auth.token.value = null;
    branch.resolve([message()]);
    await reading;
    expect(store.threadMessages.value).toEqual([]);
    expect(store.activeThreadId.value).toBeNull();
    expect(store.readerLoading.value).toBe(false);
  });
});

describe('opening the inbox (жучок №111)', () => {
  it('asks the server for the folder once when saved settings switch on «only conversations»', async () => {
    const { DEFAULT_MAIL_SETTINGS } = await import('./use-mail-settings');
    mail.settings.mockResolvedValueOnce({ ...DEFAULT_MAIL_SETTINGS, onlyConversations: true });
    mail.threads.mockClear();
    await store.init();
    await flushPromises();
    expect(mail.threads).toHaveBeenCalledTimes(1);
    expect(mail.threads.mock.calls[0]?.[3]).toEqual({ real: '1' });
    expect(store.listLoading.value).toBe(false);
  });

  it('a click on «check mail» while the list still loads starts the list again at once', async () => {
    const stuck = deferred<MailThread[]>();
    const sync = deferred<CheckResult>();
    mail.threads.mockReturnValueOnce(stuck.promise).mockResolvedValue([thread('fresh')]);
    mail.check.mockReturnValueOnce(sync.promise);
    void store.selectFolder('archive');
    expect(store.listLoading.value).toBe(true);

    const checking = store.checkMail();
    await flushPromises();
    expect(store.listLoading.value).toBe(false);
    expect(store.threads.value.map((row) => row.threadId)).toEqual(['fresh']);

    sync.resolve(checked);
    await checking;
    expect(store.checkLoading.value).toBe(false);
  });
});

describe('shelves sort the inbox', () => {
  // Было (27.10.2026, боевой): после разбора «Спама» щелчок по «Уведомлениям 942»
  // уходил запросом folder=spam&category=service и показывал «Писем нет», а
  // «Клиенты» оставались пустыми при девяти клиентских ветках во «Входящих».
  it('a shelf clicked in another folder opens in the inbox, where its counter is taken', async () => {
    await store.selectFolder('spam');
    store.activeThreadId.value = 'existing';
    mail.threads.mockClear();

    await store.selectCategory('service');

    expect(store.activeFolder.value).toBe('inbox');
    expect(mail.threads).toHaveBeenCalledTimes(1);
    expect(mail.threads.mock.calls[0]?.[0]).toBe('inbox');
    expect(mail.threads.mock.calls[0]?.[3]).toEqual({ category: 'service' });
    // Открытое письмо было из «Спама» — во «Входящих» его читалке не место.
    expect(store.activeThreadId.value).toBeNull();
  });

  it('removing the shelf keeps the folder that is open', async () => {
    await store.selectCategory('newsletter');
    mail.threads.mockClear();

    await store.selectCategory(null);

    expect(store.activeFolder.value).toBe('inbox');
    expect(mail.threads.mock.calls[0]?.[0]).toBe('inbox');
    expect(mail.threads.mock.calls[0]?.[3]).toBeUndefined();
  });
});

describe('selecting a label from trash or spam', () => {
  it.each(['trash', 'spam'] as const)('switches folder from %s to inbox when clicking a label', async (folder) => {
    await store.selectFolder(folder);
    store.activeThreadId.value = 'existing';
    mail.threads.mockClear();

    store.selectLabel(7);
    await flushPromises();

    expect(store.activeFolder.value).toBe('inbox');
    expect(store.activeLabel.value).toBe(7);
    expect(store.activeThreadId.value).toBeNull();
    expect(mail.threads).toHaveBeenCalledTimes(1);
    expect(mail.threads.mock.calls[0]?.[0]).toBe('inbox');
    expect(mail.threads.mock.calls[0]?.[3]).toEqual({ label: '7' });
  });
});
