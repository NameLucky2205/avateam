// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import type { AuthUser } from '../auth';
import { currentUser } from '../auth';

// Раздел «Каналы» в настройках платформы (GitLab 295): подключения ботов
// переезжают из рабочего раздела «Каналы» к администратору, под «Обращения».

vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { currentUser: ref<AuthUser | null>(null) };
});

const { reqTextMock, toastErrorMock } = vi.hoisted(() => ({
  reqTextMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));
vi.mock('../http', () => ({ reqText: reqTextMock }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: toastErrorMock } }));

function stub(name: string) {
  return { default: defineComponent({ name, render: () => h('div', { 'data-stub': name }) }) };
}
vi.mock('./panels/AppearancePanel.vue', () => stub('AppearancePanel'));
vi.mock('./panels/DocumentTemplatesPanel.vue', () => ({ __esModule: true, ...stub('DocumentTemplatesPanel') }));
vi.mock('./panels/ChannelsPanel.vue', () => stub('ChannelsPanel'));
vi.mock('./panels/HelpdeskPanel.vue', () => stub('HelpdeskPanel'));
vi.mock('./panels/MailboxesPanel.vue', () => stub('MailboxesPanel'));
vi.mock('./panels/MailPreferencesPanel.vue', () => stub('MailPreferencesPanel'));
vi.mock('./panels/CalendarsPanel.vue', () => stub('CalendarsPanel'));
vi.mock('./panels/TopBarPanel.vue', () => stub('TopBarPanel'));
vi.mock('./panels/MacWidgetsPanel.vue', () => stub('MacWidgetsPanel'));
vi.mock('./panels/SecurityPanel.vue', () => stub('SecurityPanel'));
vi.mock('./panels/ExportPanel.vue', () => stub('ExportPanel'));
vi.mock('./panels/TagsPanel.vue', () => stub('TagsPanel'));
vi.mock('./panels/TimezonePanel.vue', () => stub('TimezonePanel'));
vi.mock('./panels/EmailBindingsPanel.vue', () => stub('EmailBindingsPanel'));
vi.mock('./panels/SessionsPanel.vue', () => stub('SessionsPanel'));
vi.mock('./OrganizationPanel.vue', () => stub('OrganizationPanel'));
vi.mock('../NotificationSettings.vue', () => stub('NotificationSettings'));
vi.mock('../constructors/ConstructorsView.vue', () => stub('ConstructorsView'));
vi.mock('../constructors/McpAccessConstructor.vue', () => ({ __esModule: true, ...stub('McpAccessConstructor') }));
vi.mock('../constructors/McpAdminPanel.vue', () => ({ __esModule: true, ...stub('McpAdminPanel') }));

vi.mock('../constructors/TeamConstructor.vue', () => ({ __esModule: true, ...stub('TeamConstructor') }));

const compact = ref(false);
vi.mock('../composables/useMediaQuery', () => ({ useMediaQuery: () => compact }));
const { default: SettingsView } = await import('./SettingsView.vue');

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async (): Promise<void> => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };

async function mount(props: { adminAvailable?: boolean; onOpenAdmin?: () => void } = {}): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(SettingsView, props);
  app.mount(host);
  await flush();
  return host;
}
function navLabels(root: HTMLElement): string[] {
  return [...root.querySelectorAll('nav button')].map((b) => b.textContent?.trim() ?? '');
}
function user(role: AuthUser['role']): AuthUser {
  return { id: 1, login: role, name: role, role };
}

beforeEach(() => { compact.value = false; history.replaceState(null, '', '/'); });
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; host = undefined; currentUser.value = null; });

describe('разделение личных и общих настроек MCP', () => {
  it('дополнительная ограничивающая роль исключает управление MCP', async () => {
    currentUser.value = { ...user('admin'), permissionRoleId: 7 };
    history.replaceState(null, '', '/#view=settings&s=mcp');
    const root = await mount();
    await vi.dynamicImportSettled();
    expect(root.querySelector('[data-stub="McpAccessConstructor"]')).not.toBeNull();
    expect(root.querySelector('[data-stub="McpAdminPanel"]')).toBeNull();
  });

  it.each(['mcp', 'my-mcp'])('сотрудник открывает только личные ключи по ссылке %s', async (screen) => {
    currentUser.value = user('member');
    history.replaceState(null, '', '/#view=settings&s=' + screen);
    const root = await mount();
    await vi.dynamicImportSettled();
    expect(navLabels(root)).toContain('Мои ИИ-агенты и MCP');
    expect(navLabels(root)).not.toContain('Доступ к API (MCP)');
    expect(root.querySelector('[data-stub="McpAccessConstructor"]')).not.toBeNull();
    expect(root.querySelector('[data-stub="McpAdminPanel"]')).toBeNull();
    expect(window.location.hash).toContain('s=my-mcp');
  });

  it.each(['admin', 'owner'] as const)('для %s старая ссылка открывает управление, личные ключи доступны отдельно', async (role) => {
    currentUser.value = user(role);
    history.replaceState(null, '', '/#view=settings&s=mcp');
    const root = await mount();
    await vi.dynamicImportSettled();
    expect(navLabels(root)).toContain('Доступ к API (MCP)');
    expect(root.querySelector('[data-stub="McpAdminPanel"]')).not.toBeNull();
    root.querySelectorAll<HTMLButtonElement>('nav button').forEach(button => {
      if (button.textContent?.trim() === 'Мои ИИ-агенты и MCP') button.click();
    });
    await flush();
    await vi.dynamicImportSettled();
    expect(root.querySelector('[data-stub="McpAccessConstructor"]')).not.toBeNull();
    expect(root.querySelector('[data-stub="McpAdminPanel"]')).toBeNull();
  });

  it('внешний клиент не открывает выдачу личных ключей по ссылке', async () => {
    currentUser.value = { ...user('member'), isStaff: false };
    history.replaceState(null, '', '/#view=settings&s=my-mcp');
    const root = await mount();
    expect(navLabels(root)).not.toContain('Мои ИИ-агенты и MCP');
    expect(root.querySelector('[data-stub="McpAccessConstructor"]')).toBeNull();
  });
});

describe('переходы между разделами настроек', () => {
  it.each([true, false])('сохраняет «Типы объектов» по прямой ссылке и после обновления (компактный вид %s)', async (small) => {
    compact.value = small;
    currentUser.value = user('admin');
    const hash = '#view=settings&s=constructor';
    history.replaceState(null, '', '/' + hash);
    for (let visit = 0; visit < 2; visit++) {
      const root = await mount();
      expect(root.querySelector('[data-stub="ConstructorsView"]')).not.toBeNull();
      expect(root.querySelector('h2')?.textContent?.trim()).toBe('Типы объектов');
      expect(root.querySelector('nav [aria-current="page"]')?.textContent?.trim()).toBe('Типы объектов');
      expect(window.location.hash).toBe(hash);
      if (!visit) { app!.unmount(); root.remove(); }
    }
  });

  it.each([['contract-templates', 'word'], ['documents&tpl=print', 'print']])('сохраняет переход к шаблонам по ссылке %s', async (screen, part) => {
    currentUser.value = user('owner');
    history.replaceState(null, '', '/#view=settings&s=' + screen);
    const root = await mount();
    await vi.dynamicImportSettled();
    expect(root.querySelector('[data-stub="DocumentTemplatesPanel"]')).not.toBeNull();
    expect(window.location.hash).toBe(`#view=settings&s=documents&tpl=${part}`);
  });

  it('на телефоне открывает ссылку, сохраняет адрес в меню и возвращает фокус', async () => {
    compact.value = true;
    currentUser.value = user('member');
    history.replaceState(null, '', '/#view=settings&s=topbar');
    const root = await mount();
    const menu = root.querySelector('aside')!;
    const back = [...root.querySelectorAll('button')].find((item) => item.textContent?.trim() === 'Назад к разделам настроек')!;
    const screen = root.querySelector('[data-stub="TopBarPanel"]');
    expect(screen).not.toBeNull();
    expect(menu.style.display).toBe('none');
    back.click(); await flush();
    expect(menu.style.display).not.toBe('none');
    expect(back.parentElement?.style.display).toBe('none');
    expect(root.querySelector('[data-stub="TopBarPanel"]')).toBe(screen);
    expect(window.location.hash).toContain('s=topbar');
    expect(document.activeElement?.textContent?.trim()).toBe('Верхняя панель');
    const timezone = [...menu.querySelectorAll('button')].find((item) => item.textContent?.trim() === 'Часовой пояс');
    timezone!.click(); await flush();
    expect(window.location.hash).toContain('s=timezone');
    expect(root.querySelector('[data-stub="TimezonePanel"]')).not.toBeNull();
    expect(document.activeElement).toBe(back);
    expect(menu.style.display).toBe('none');
    compact.value = false; await flush();
    expect(menu.style.display).not.toBe('none');
    expect(root.contains(back)).toBe(false);
  });

  it('открывает список сотрудников при доступе к администрированию', async () => {
    currentUser.value = user('admin');
    const onOpenAdmin = vi.fn();
    const root = await mount({ adminAvailable: true, onOpenAdmin });
    const link = root.querySelector<HTMLButtonElement>('aside > button')!;
    expect(link.textContent).toContain('Сотрудники и доступы');
    link.click();
    expect(onOpenAdmin).toHaveBeenCalledOnce();
    currentUser.value = user('member'); await flush();
    expect(root.textContent).not.toContain('Сотрудники и доступы');
  });

  it('не показывает ссылку администратору со скрытым разделом', async () => {
    currentUser.value = user('admin');
    expect((await mount({ adminAvailable: false })).textContent).not.toContain('Сотрудники и доступы');
  });
});

describe('команды в настройках платформы', () => {
  it('показывает администратору знакомое название и сохраняет старый адрес', async () => {
    currentUser.value = user('admin');
    const root = await mount();
    const item = [...root.querySelectorAll<HTMLButtonElement>('nav button')]
      .find((button) => button.textContent?.trim() === 'Команды (отделы)');
    expect(item).toBeDefined();
    item!.click(); await flush();
    expect(root.querySelector('[data-stub="TeamConstructor"]')).not.toBeNull();
    expect(window.location.hash).toContain('s=teams');
  });

  it('не показывает управление командами рядовому сотруднику', async () => {
    currentUser.value = user('member');
    expect(navLabels(await mount())).not.toContain('Команды (отделы)');
  });
});

describe('раздел «Каналы» в настройках', () => {
  it('администратор видит «Каналы» сразу после «Обращений» и открывает панель подключений', async () => {
    currentUser.value = user('admin');
    const root = await mount();
    const labels = navLabels(root);
    expect(labels.indexOf('Каналы')).toBe(labels.indexOf('Обращения') + 1);
    const button = [...root.querySelectorAll('nav button')].find((b) => b.textContent?.trim() === 'Каналы') as HTMLButtonElement;
    button.click();
    await flush();
    expect(root.querySelector('[data-stub="ChannelsPanel"]')).not.toBeNull();
    expect(window.location.hash).toContain('s=channels');
  });

  it('адрес s=channels открывает раздел сразу', async () => {
    currentUser.value = user('owner');
    history.replaceState(null, '', '/#view=settings&s=channels');
    const root = await mount();
    expect(root.querySelector('[data-stub="ChannelsPanel"]')).not.toBeNull();
  });

  it('у сотрудника пункта «Каналы» нет', async () => {
    currentUser.value = user('member');
    const root = await mount();
    expect(navLabels(root)).not.toContain('Каналы');
  });
});

describe('TEAM-027: история браузера, ⌘/ фокус поиска и единый заголовок конструкторов', () => {
  it('пишет переход по экранам в историю (pushState) и реагирует на popstate («Назад»)', async () => {
    currentUser.value = user('admin');
    history.replaceState(null, '', '/#view=settings');
    const pushSpy = vi.spyOn(history, 'pushState');
    const root = await mount();

    const notificationsBtn = [...root.querySelectorAll<HTMLButtonElement>('nav button')]
      .find((b) => b.textContent?.trim() === 'Уведомления')!;
    notificationsBtn.click();
    await flush();

    expect(pushSpy).toHaveBeenCalled();
    expect(window.location.hash).toBe('#view=settings&s=notifications');
    expect(root.querySelector('[data-stub="NotificationSettings"]')).not.toBeNull();

    const channelsBtn = [...root.querySelectorAll<HTMLButtonElement>('nav button')]
      .find((b) => b.textContent?.trim() === 'Каналы')!;
    channelsBtn.click();
    await flush();

    expect(window.location.hash).toBe('#view=settings&s=channels');
    expect(root.querySelector('[data-stub="ChannelsPanel"]')).not.toBeNull();

    // Симулируем шаг «Назад» браузера: URL вернулся на notifications + событие popstate.
    history.replaceState(null, '', '/#view=settings&s=notifications');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await flush();

    expect(root.querySelector('[data-stub="NotificationSettings"]')).not.toBeNull();
    expect(root.querySelector('nav [aria-current="page"]')?.textContent?.trim()).toBe('Уведомления');
    pushSpy.mockRestore();
  });

  it('фокусирует поиск настроек по ⌘/ и Ctrl+/ (e.code === Slash)', async () => {
    currentUser.value = user('member');
    const root = await mount();
    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(document.activeElement).not.toBe(search);

    window.dispatchEvent(new KeyboardEvent('keydown', { metaKey: true, code: 'Slash', key: '/', cancelable: true }));
    await flush();
    expect(document.activeElement).toBe(search);

    search.blur();
    window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, code: 'Slash', key: '/', cancelable: true }));
    await flush();
    expect(document.activeElement).toBe(search);
  });

  it('не дублирует видимый <header> для экранов со своим заголовком (Типы объектов), но сохраняет sr-only h2', async () => {
    currentUser.value = user('admin');
    history.replaceState(null, '', '/#view=settings&s=constructor');
    const root = await mount();
    expect(root.querySelector('[data-stub="ConstructorsView"]')).not.toBeNull();
    expect(root.querySelector('header')).toBeNull();
    const h2 = root.querySelector('h2');
    expect(h2?.textContent?.trim()).toBe('Типы объектов');
    expect(h2?.classList.contains('sr-only')).toBe(true);

    const channelsBtn = [...root.querySelectorAll<HTMLButtonElement>('nav button')]
      .find((b) => b.textContent?.trim() === 'Каналы')!;
    channelsBtn.click();
    await flush();
    expect(root.querySelector('header h2')?.textContent?.trim()).toBe('Каналы');
  });

  it('открывает документацию API (/api/docs) через авторизованный reqText и Blob-вкладку с noopener,noreferrer', async () => {
    reqTextMock.mockReset().mockResolvedValueOnce('<html><body>OpenAPI Docs</body></html>');
    toastErrorMock.mockReset();
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-docs');
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);

    currentUser.value = user('admin');
    history.replaceState(null, '', '/#view=settings&s=mcp');
    const root = await mount();
    await vi.dynamicImportSettled();

    expect(root.querySelector('a[href="/api/docs"]')).toBeNull();
    const docsBtn = [...root.querySelectorAll<HTMLButtonElement>('header button')]
      .find((b) => b.textContent?.includes('Открыть документацию API'))!;
    expect(docsBtn).toBeDefined();
    docsBtn.click();
    await flush();

    expect(reqTextMock).toHaveBeenCalledWith('/api/docs');
    expect(createUrlSpy).toHaveBeenCalledOnce();
    expect(openSpy).toHaveBeenCalledWith('blob:mock-docs', '_blank', 'noopener,noreferrer');

    reqTextMock.mockRejectedValueOnce(new Error('HTTP 403'));
    docsBtn.click();
    await flush();
    expect(toastErrorMock).toHaveBeenCalledWith('HTTP 403');

    createUrlSpy.mockRestore();
    openSpy.mockRestore();
  });
});
