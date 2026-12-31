// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { HttpError } from './http';

const storage = vi.hoisted(() => {
  const data = new Map<string, string>();
  const s = {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, String(v)); },
    removeItem: (k: string) => { data.delete(k); },
    clear: () => { data.clear(); },
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: s });
  return s;
});

const mocks = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  views: vi.fn(),
  recordsLookup: vi.fn(),
  refreshMe: vi.fn(),
  logout: vi.fn(),
  clearRecent: vi.fn(),
  loadUiPrefs: vi.fn(),
  kbSpaces: vi.fn(),
  kbAccess: vi.fn(),
  whatsNewCheck: vi.fn(),
  whatsNewReset: vi.fn(),
}));

const currentUserRef = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));

vi.mock('./api', () => ({
  api: {
    bootstrap: mocks.bootstrap,
    views: mocks.views,
    recordsLookup: mocks.recordsLookup,
    deleteView: vi.fn(),
    createView: vi.fn(),
    record: vi.fn(),
    searchRecords: vi.fn(),
  },
}));

vi.mock('./api/kb', () => ({
  kbApi: {
    spaces: mocks.kbSpaces,
    access: mocks.kbAccess,
  },
}));

vi.mock('./auth', async () => {
  const { ref } = await import('vue');
  const user = ref<Record<string, unknown> | null>(null);
  currentUserRef.value = user as unknown as Record<string, unknown>;
  return {
    currentUser: user,
    logout: mocks.logout,
    refreshMe: mocks.refreshMe,
    sectionOpen: () => true,
  };
});

vi.mock('./recent', async () => {
  const { ref } = await import('vue');
  return {
    clearRecent: mocks.clearRecent,
    recent: ref([]),
  };
});

vi.mock('./ui-prefs', () => ({
  loadUiPrefs: mocks.loadUiPrefs,
  saveUiPrefs: vi.fn(),
}));

vi.mock('./whats-new/use-whats-new', async () => {
  const { ref } = await import('vue');
  return {
    useWhatsNew: () => ({
      open: ref(false),
      hasUnseen: ref(false),
      check: mocks.whatsNewCheck,
      reset: mocks.whatsNewReset,
      openFromMenu: vi.fn(),
      close: vi.fn(),
    }),
  };
});

vi.mock('./holidays/state', async () => {
  const { ref } = await import('vue');
  return {
    activeHoliday: ref(null),
    decorations: ref(null),
    holidayDialogOpen: ref(false),
    useHolidayCalendar: () => ({}),
  };
});
vi.mock('./holidays/useHolidayWelcome', () => ({ useHolidayWelcome: () => ({}) }));
vi.mock('./use-activity-presence', () => ({ useActivityPresence: () => undefined }));
vi.mock('./mail/unread-badge', async () => {
  const { ref } = await import('vue');
  return { mailUnread: ref(0), startMailUnread: vi.fn(), stopMailUnread: vi.fn() };
});
vi.mock('./mail/use-mail', () => ({ useMail: () => ({ openMessageById: vi.fn() }) }));
vi.mock('./overview/use-overview', async () => {
  const { ref } = await import('vue');
  return { useOverview: () => ({ navCompact: ref(false) }) };
});
vi.mock('./composables/useMediaQuery', async () => {
  const { ref } = await import('vue');
  return { useMediaQuery: () => ref(false) };
});
vi.mock('./composables/useResizableWidth', async () => {
  const { ref } = await import('vue');
  return {
    useResizableWidth: () => ({
      width: ref(220),
      startResize: vi.fn(),
      reset: vi.fn(),
      onKey: vi.fn(),
    }),
  };
});
vi.mock('./edition', () => ({ hasCapability: () => true }));

vi.mock('./OverviewDashboard.vue', () => ({ __esModule: true, default: { template: '<div data-test="stub-overview">OverviewDashboard</div>' } }));
vi.mock('./tasks/SingularityTasks.vue', () => ({ __esModule: true, default: { template: '<div data-test="stub-tasks">SingularityTasks</div>' } }));
vi.mock('./CommandPalette.vue', () => ({ __esModule: true, default: { template: '<div />' } }));
vi.mock('./whats-new/WhatsNewDialog.vue', () => ({ __esModule: true, default: { template: '<div />' } }));
vi.mock('./settings/PasswordDialog.vue', () => ({ __esModule: true, default: { template: '<div />' } }));
vi.mock('./profile/MyProfileDialog.vue', () => ({ __esModule: true, default: { template: '<div />' } }));
vi.mock('./bugs/BugReportDialog.vue', () => ({ __esModule: true, default: { template: '<div />' } }));
vi.mock('./ai/AiAskPanel.vue', () => ({ __esModule: true, default: { template: '<div />' } }));
vi.mock('./LoginView.vue', () => ({ default: { template: '<div data-test="stub-login">LoginView</div>' } }));
vi.mock('./edition/EditionBanner.vue', () => ({ default: { template: '<div>EditionBanner</div>' } }));
vi.mock('./edition/UpgradeNotice.vue', () => ({ default: { template: '<div>UpgradeNotice</div>' } }));
vi.mock('./NotificationBell.vue', () => ({ default: { template: '<div>NotificationBell</div>' } }));
vi.mock('./profile/UserAvatar.vue', () => ({ default: { template: '<div>UserAvatar</div>' } }));
vi.mock('./components/LanguageSwitcher.vue', () => ({ default: { template: '<div>LanguageSwitcher</div>' } }));
vi.mock('./components/GlobalConfirmDialog.vue', () => ({ default: { template: '<div>GlobalConfirmDialog</div>' } }));
vi.mock('./components/ui/sonner', () => ({
  Toaster: { template: '<div>Toaster</div>' },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('./tasks/TaskScopePicker.vue', () => ({ default: { template: '<div>TaskScopePicker</div>' } }));
vi.mock('./tasks/TaskFilterPanel.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('./mail/MailFolders.vue', () => ({ default: { template: '<div>MailFolders</div>' } }));
vi.mock('./chronicle/ChronicleFilters.vue', () => ({ default: { template: '<div>ChronicleFilters</div>' } }));
vi.mock('./overview/OverviewNav.vue', () => ({ default: { template: '<div>OverviewNav</div>' } }));
vi.mock('@/components/ui/dropdown-menu', () => {
  const wrap = { template: '<div><slot /></div>' };
  const item = {
    emits: ['select'],
    template: '<button type="button" @click="$emit(\'select\')"><slot /></button>',
  };
  return {
    DropdownMenu: wrap,
    DropdownMenuTrigger: wrap,
    DropdownMenuContent: wrap,
    DropdownMenuItem: item,
    DropdownMenuSeparator: wrap,
    DropdownMenuLabel: wrap,
  };
});

import AppRoot from './App.vue';
import { currentUser } from './auth';

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

beforeEach(() => {
  storage.clear();
  vi.clearAllMocks();
  window.location.hash = '#view=overview';
  mocks.refreshMe.mockResolvedValue(undefined);
  mocks.logout.mockImplementation(async () => { currentUser.value = null; });
  mocks.loadUiPrefs.mockResolvedValue({});
  mocks.recordsLookup.mockResolvedValue([]);
  mocks.views.mockResolvedValue([]);
  mocks.kbSpaces.mockResolvedValue([]);
  mocks.kbAccess.mockResolvedValue({ canRead: false, canWrite: false });
  mocks.whatsNewCheck.mockResolvedValue(undefined);
  currentUser.value = { id: 7, accountId: 1, login: 'owner', name: 'Владелец', role: 'owner', isStaff: true };
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  currentUser.value = null;
  window.location.hash = '';
});

function mountApp(): HTMLDivElement {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(AppRoot);
  app.mount(host);
  return host;
}

describe('App.vue — стартовая ошибка сети / 500 и восстановление (#658)', () => {
  it('показывает локализованное сообщение вместо «Failed to fetch» и восстанавливает работу по кнопке «Повторить»', async () => {
    mocks.bootstrap
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({
        objectTypes: [{ id: 1, key: 'task', name: 'Задачи', base: 'task' }],
        teams: [],
        views: [],
      });

    const el = mountApp();
    await flush();

    const alert = el.querySelector<HTMLElement>('[data-test="app-bootstrap-error"]');
    expect(alert).not.toBeNull();
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('Нет связи с сервером. Проверьте подключение к интернету.');
    expect(alert?.textContent).not.toContain('Failed to fetch');

    const retryBtn = el.querySelector<HTMLButtonElement>('[data-test="app-bootstrap-retry"]');
    expect(retryBtn).not.toBeNull();
    expect(retryBtn?.textContent).toContain('Повторить');

    retryBtn!.click();
    await flush();

    expect(mocks.bootstrap).toHaveBeenCalledTimes(2);
    expect(el.querySelector('[data-test="app-bootstrap-error"]')).toBeNull();
    expect(el.querySelector('[data-test="stub-overview"]')).not.toBeNull();
  });

  it('локализует HTTP 500 и автоматически восстанавливает загрузку при событии online', async () => {
    mocks.bootstrap
      .mockRejectedValueOnce(new HttpError('HTTP 500', { status: 500 }))
      .mockResolvedValueOnce({
        objectTypes: [{ id: 1, key: 'task', name: 'Задачи', base: 'task' }],
        teams: [],
        views: [],
      });

    const el = mountApp();
    await flush();

    const alert = el.querySelector<HTMLElement>('[data-test="app-bootstrap-error"]');
    expect(alert?.textContent).toContain('Ошибка на сервере. Попробуйте повторить через минуту.');
    expect(alert?.textContent).not.toContain('HTTP 500');

    window.dispatchEvent(new Event('online'));
    await flush();

    expect(mocks.bootstrap).toHaveBeenCalledTimes(2);
    expect(el.querySelector('[data-test="app-bootstrap-error"]')).toBeNull();
    expect(el.querySelector('[data-test="stub-overview"]')).not.toBeNull();
  });

  it('очищает недавние записи при выходе из приложения через меню пользователя (#508)', async () => {
    mocks.bootstrap.mockResolvedValue({
      objectTypes: [{ id: 1, key: 'task', name: 'Задачи', base: 'task' }],
      teams: [],
      views: [],
    });

    const el = mountApp();
    await flush();

    const logoutBtn = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Выход'));
    expect(logoutBtn).toBeDefined();
    logoutBtn!.click();
    await flush();

    expect(mocks.clearRecent).toHaveBeenCalledTimes(1);
    expect(mocks.logout).toHaveBeenCalledTimes(1);
  });
});
