// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import MailboxesPanel from './MailboxesPanel.vue';

const mocks = vi.hoisted(() => ({
  mailboxes: vi.fn(),
  updateMailbox: vi.fn(),
  createMailbox: vi.fn(),
  testMailbox: vi.fn(),
  syncMailbox: vi.fn(),
  mailboxFolders: vi.fn(),
  oauthProviders: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../api', () => ({
  api: {
    mail: {
      mailboxes: mocks.mailboxes,
      updateMailbox: mocks.updateMailbox,
      createMailbox: mocks.createMailbox,
      testMailbox: mocks.testMailbox,
      oauthProviders: mocks.oauthProviders,
      reclassify: vi.fn(),
      syncMailbox: mocks.syncMailbox,
      deleteMailbox: vi.fn(),
      mailboxFolders: mocks.mailboxFolders,
      setTeamFeed: vi.fn(),
      oauthStart: vi.fn(),
    },
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }
};

const customBox = {
  id: 7,
  name: 'QA-TEST',
  email: 'qa@company.example',
  incomingHost: 'imap.company.example',
  incomingPort: 993,
  incomingSsl: true,
  folder: 'INBOX',
  spamFolder: null,
  leaveCopies: true,
  enabled: true,
  outgoingHost: 'smtp.company.example',
  outgoingPort: 465,
  outgoingSsl: true,
  smtpUseIncoming: false,
  smtpUser: 'smtp-relay@company.example',
  isDefault: false,
  authType: 'password' as const,
  oauthProvider: null,
  lastSyncAt: null,
  lastError: null,
  lastSuccessAt: null,
  lastInboundAt: null,
  failStreak: 0,
  sentFolder: null,
  sentSyncedAt: null,
  sentError: null,
  appendSent: false,
  teamFeed: false,
  supportLine: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.oauthProviders.mockResolvedValue({});
  mocks.mailboxes.mockResolvedValue([customBox]);
  mocks.updateMailbox.mockImplementation(async (_id: number, input: Record<string, unknown>) => ({ ...customBox, ...input }));
  mocks.createMailbox.mockImplementation(async (input: Record<string, unknown>) => ({ ...customBox, ...input, id: 99 }));
  mocks.testMailbox.mockResolvedValue({ ok: true });
  mocks.syncMailbox.mockResolvedValue({ inserted: 0 });
  mocks.mailboxFolders.mockResolvedValue([]);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe('MailboxesPanel: сохранение отдельного логина SMTP при редактировании (#685)', () => {
  it('подставляет сохранённый smtpUser в форму и отправляет его при сохранении изменённого описания', async () => {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(MailboxesPanel);
    app.mount(host);
    await flush();

    const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Редактировать"]')!;
    editBtn.click();
    await flush();

    const smtpUserInput = host.querySelector<HTMLInputElement>('#mb-suser')!;
    expect(smtpUserInput.value).toBe('smtp-relay@company.example');

    const nameInput = host.querySelector<HTMLInputElement>('#mb-name')!;
    nameInput.value = 'QA-TEST (новое описание)';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    const saveBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Сохранить')!;
    saveBtn.click();
    await flush();

    expect(mocks.updateMailbox).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        name: 'QA-TEST (новое описание)',
        smtpUseIncoming: false,
        smtpUser: 'smtp-relay@company.example',
      }),
    );
  });

  it('сохраняет отдельный smtpUser и при нажатии «Сохранить и протестировать»', async () => {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(MailboxesPanel);
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('button[aria-label="Редактировать"]')!.click();
    await flush();

    const saveAndTestBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Сохранить и протестировать'))!;
    saveAndTestBtn.click();
    await flush();

    expect(mocks.updateMailbox).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        smtpUseIncoming: false,
        smtpUser: 'smtp-relay@company.example',
      }),
    );
    expect(mocks.testMailbox).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 7,
        smtpUseIncoming: false,
        smtpUser: 'smtp-relay@company.example',
      }),
    );
  });
});

describe('MailboxesPanel: статус связи, гонка папок, реквизиты SMTP и дубликаты (#686–#689)', () => {
  function mountPanel(): HTMLDivElement {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(MailboxesPanel);
    app.mount(host);
    return host;
  }

  it('сбрасывает устаревший статус liveCheck после сохранения и после успешной синхронизации (#689)', async () => {
    const syncedAt = new Date().toISOString();
    mocks.mailboxes
      .mockResolvedValueOnce([{ ...customBox, lastSyncAt: null, lastError: null }])
      .mockResolvedValueOnce([{ ...customBox, lastSyncAt: syncedAt, lastSuccessAt: syncedAt, lastError: null }]);
    mocks.testMailbox.mockRejectedValueOnce(new Error('Invalid credentials'));
    mocks.syncMailbox.mockResolvedValueOnce({ inserted: 1 });

    const root = mountPanel();
    await flush();

    // 1. Неудачная ручная проверка ставит статус «Нет связи».
    root.querySelector<HTMLButtonElement>('button[aria-label="Проверить соединение"]')!.click();
    await flush();
    expect(root.textContent).toContain('Нет связи');

    // 2. Успешная синхронизация снимает устаревший liveCheck и показывает «Подключено».
    root.querySelector<HTMLButtonElement>('button[aria-label="Синхронизировать"]')!.click();
    await flush();
    expect(root.textContent).toContain('Подключено');
    expect(root.textContent).not.toContain('Нет связи');

    // 3. Обратный сценарий: успешная проверка («Подключено»), затем сохранение с ошибкой сервера -> статус обновляется.
    mocks.testMailbox.mockResolvedValueOnce({ ok: true });
    root.querySelector<HTMLButtonElement>('button[aria-label="Проверить соединение"]')!.click();
    await flush();
    expect(root.textContent).toContain('Подключено');

    mocks.mailboxes.mockResolvedValueOnce([{ ...customBox, lastSyncAt: syncedAt, lastSuccessAt: syncedAt, lastError: 'Auth failed' }]);
    root.querySelector<HTMLButtonElement>('button[aria-label="Редактировать"]')!.click();
    await flush();
    const saveBtn = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Сохранить')!;
    saveBtn.click();
    await flush();
    expect(root.textContent).toContain('Ошибка');
    expect(root.textContent).not.toContain('Подключено');
  });

  it('отбрасывает запоздавший список папок прежнего ящика после переключения на другой ящик или «Новый» (#688)', async () => {
    const boxB = { ...customBox, id: 8, email: 'second@company.example', name: 'Second' };
    mocks.mailboxes.mockResolvedValue([customBox, boxB]);

    let resolveFoldersA!: (v: Array<{ path: string; role: string | null }>) => void;
    mocks.mailboxFolders.mockReturnValueOnce(new Promise((resolve) => { resolveFoldersA = resolve; }));

    const root = mountPanel();
    await flush();

    const editButtons = root.querySelectorAll<HTMLButtonElement>('button[aria-label="Редактировать"]');
    editButtons[0]!.click();
    await flush();

    const discoverBtn = [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Получить папки с сервера'))!;
    discoverBtn.click();
    await flush();
    expect(discoverBtn.disabled).toBe(true);

    // Переключаемся на второй ящик до завершения запроса первого.
    editButtons[1]!.click();
    await flush();
    expect(discoverBtn.disabled).toBe(false);

    // Запоздавший ответ для ящика A не должен попасть в форму ящика B и не должен показывать тост.
    resolveFoldersA([{ path: 'ONLY_IN_BOX_A', role: null }]);
    await flush();

    expect(root.textContent).not.toContain('ONLY_IN_BOX_A');
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it('повторное сохранение нового ящика после неудачной проверки соединения обновляет его вместо создания дубликата (#686)', async () => {
    mocks.mailboxes.mockResolvedValueOnce([]);
    const createdBox = { ...customBox, id: 99, email: 'new@company.example' };
    mocks.createMailbox.mockResolvedValueOnce(createdBox);
    mocks.mailboxes.mockResolvedValue([createdBox]);
    mocks.testMailbox.mockRejectedValueOnce(new Error('Wrong password'));
    mocks.updateMailbox.mockResolvedValueOnce(createdBox);

    const root = mountPanel();
    await flush();

    const setInput = (selector: string, val: string): void => {
      const el = root.querySelector<HTMLInputElement>(selector)!;
      el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setInput('#mb-email', 'new@company.example');
    setInput('#mb-pass', 'wrong-pass');
    setInput('#mb-ihost', 'imap.company.example');
    setInput('#mb-ohost', 'smtp.company.example');
    await flush();

    const saveAndTestBtn = [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Сохранить и протестировать'))!;
    saveAndTestBtn.click();
    await flush();

    expect(mocks.createMailbox).toHaveBeenCalledTimes(1);
    expect(mocks.updateMailbox).not.toHaveBeenCalled();
    expect(root.textContent).toContain('Редактирование ящика');
    expect(root.textContent).toContain('Нет связи');

    // Исправляем пароль и сохраняем повторно — должен обновиться ящик #99, а не создаться второй.
    setInput('#mb-pass', 'correct-pass');
    await flush();
    const saveBtn = [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.trim() === 'Сохранить')!;
    saveBtn.click();
    await flush();

    expect(mocks.createMailbox).toHaveBeenCalledTimes(1);
    expect(mocks.updateMailbox).toHaveBeenCalledTimes(1);
    expect(mocks.updateMailbox).toHaveBeenCalledWith(99, expect.objectContaining({
      email: 'new@company.example',
      password: 'correct-pass',
    }));
  });

  it('очищает отдельный пароль SMTP в форме при переключении на данные сервера входящей почты (#687)', async () => {
    const root = mountPanel();
    await flush();

    root.querySelector<HTMLButtonElement>('button[aria-label="Редактировать"]')!.click();
    await flush();

    const smtpPassInput = root.querySelector<HTMLInputElement>('#mb-spass')!;
    smtpPassInput.value = 'separate-smtp-secret';
    smtpPassInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    // Включаем «Использовать данные сервера входящей почты».
    const useIncomingCheckbox = root.querySelector<HTMLElement>('[aria-label="Использовать данные сервера входящей почты"]')!;
    useIncomingCheckbox.click();
    await flush();

    const saveBtn = [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.trim() === 'Сохранить')!;
    saveBtn.click();
    await flush();

    expect(mocks.updateMailbox).toHaveBeenCalledTimes(1);
    const payload = mocks.updateMailbox.mock.calls[0]![1] as Record<string, unknown>;
    expect(payload.smtpUseIncoming).toBe(true);
    expect(payload.smtpPass).toBeUndefined();
    expect(payload.smtpUser).toBeUndefined();
  });
});
