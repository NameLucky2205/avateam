// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { AuthUser } from '../../auth';
import type { CalendarTimePreferences } from '../../api';
import { currentUser } from '../../auth';
import TimezonePanel from './TimezonePanel.vue';

const { preferences, savePreferences, setCalendarTimeZone, success, error } = vi.hoisted(() => ({
  preferences: vi.fn(), savePreferences: vi.fn(), setCalendarTimeZone: vi.fn(), success: vi.fn(), error: vi.fn(),
}));
vi.mock('../../api', () => ({ api: { calendar: { preferences, savePreferences } } }));
vi.mock('../../auth', async () => {
  const { ref } = await import('vue');
  return { currentUser: ref<AuthUser | null>(null) };
});
vi.mock('../../calendar/calendar-timezone', () => ({ setCalendarTimeZone }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success, error } }));

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function prefs(timeZone: string): CalendarTimePreferences {
  return { timeZone, personalTimeZone: timeZone, organizationTimeZone: 'UTC' };
}
function user(id: number): AuthUser {
  return { id, login: `user-${id}`, name: `Пользователь ${id}`, role: 'member' };
}

let app: App | undefined;
let host: HTMLDivElement;
const flush = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };
function mount(): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(TimezonePanel) });
  app.mount(host);
}
function saveButton(): HTMLButtonElement {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Сохранить'))!;
}
async function choose(timeZone: string): Promise<void> {
  const select = host.querySelector<HTMLSelectElement>('#personal-timezone')!;
  select.value = timeZone;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await nextTick();
}

beforeEach(() => {
  vi.clearAllMocks();
  preferences.mockReset();
  savePreferences.mockReset();
  currentUser.value = user(1);
  preferences.mockResolvedValue(prefs('Europe/Moscow'));
});
afterEach(() => { app?.unmount(); app = undefined; host?.remove(); });

describe('настройка личного пояса при смене пользователя', () => {
  it('не показывает настройки прежнего пользователя после завершения его загрузки', async () => {
    const get = deferred<CalendarTimePreferences>();
    preferences.mockReturnValueOnce(get.promise);
    mount();
    currentUser.value = user(2);
    get.resolve(prefs('Europe/Moscow'));
    await flush();

    expect(host.querySelector('#personal-timezone')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Загружаем настройки времени');
    expect(setCalendarTimeZone).not.toHaveBeenCalled();
  });

  it('сохранение текущим пользователем обновляет глобальный пояс после ответа', async () => {
    const patch = deferred<CalendarTimePreferences>();
    savePreferences.mockReturnValueOnce(patch.promise);
    mount(); await flush();
    await choose('Asia/Yakutsk');
    expect(saveButton().disabled).toBe(false);
    saveButton().click(); await nextTick();
    expect(savePreferences).toHaveBeenCalledWith('Asia/Yakutsk');
    expect(setCalendarTimeZone).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(true);

    patch.resolve(prefs('Asia/Yakutsk')); await flush();
    expect(setCalendarTimeZone).toHaveBeenCalledOnce();
    expect(setCalendarTimeZone).toHaveBeenCalledWith('Asia/Yakutsk');
    expect(success).toHaveBeenCalledWith('Основной часовой пояс сохранён');
    expect(saveButton().disabled).toBe(true);
  });

  it('запоздалый ответ сохранения прежней сессии не меняет глобальный пояс', async () => {
    const patch = deferred<CalendarTimePreferences>();
    savePreferences.mockReturnValueOnce(patch.promise);
    mount(); await flush();
    await choose('Asia/Yakutsk');
    saveButton().click(); await nextTick();
    expect(savePreferences).toHaveBeenCalledWith('Asia/Yakutsk');
    currentUser.value = user(2);
    patch.resolve(prefs('Asia/Yakutsk')); await flush();

    expect(setCalendarTimeZone).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
