// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { toast } from '@/components/ui/sonner';
import { req } from '../http';
import { createTheme, presets } from './calendar';
import { holidayDialogOpen, holidayState } from './state';
import { useHolidayWelcome } from './useHolidayWelcome';

vi.mock('../http', () => ({ req: vi.fn().mockResolvedValue({}) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { custom: vi.fn(() => 123), dismiss: vi.fn() } }));
const visibility = ref('visible');
vi.mock('@vueuse/core', () => ({ useDocumentVisibility: () => visibility }));

const active = createTheme(presets[0], '2026-12-13');
const state = {
  today: '2026-12-13', timeZone: 'Asia/Yakutsk', canManage: false, themes: [],
  revision: 0, active, preferences: null, welcomeSeen: false, badges: {},
};
let app: App;
function mount() {
  const staff = ref<number | null>(10);
  const blocked = ref(false);
  app = createApp({ setup() {
    useHolidayWelcome(staff, blocked);
    return () => h('div');
  } });
  app.mount(document.createElement('div'));
  return { staff, blocked };
}
function notification() {
  return vi.mocked(toast.custom).mock.calls.at(-1)![1]!.componentProps as { onShown(): void; onConfigure(): void };
}
afterEach(() => {
  app.unmount();
  holidayDialogOpen.value = false;
  holidayState.value = null;
  visibility.value = 'visible';
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('дожидается видимой вкладки и закрытия новостей, отмечает показ один раз, не фиксируя общие настройки', async () => {
  visibility.value = 'hidden';
  const { blocked } = mount();
  holidayState.value = state;
  await nextTick();
  expect(toast.custom).not.toHaveBeenCalled();
  blocked.value = true;
  visibility.value = 'visible';
  await nextTick();
  expect(toast.custom).not.toHaveBeenCalled();
  blocked.value = false;
  await nextTick();
  expect(req).not.toHaveBeenCalled();
  notification().onShown();
  holidayState.value = { ...state };
  await nextTick();
  notification().onConfigure();
  await nextTick();
  expect(holidayDialogOpen.value).toBe(true);
  expect(toast.dismiss).toHaveBeenCalledWith(123);
  expect(req).toHaveBeenCalledExactlyOnceWith('/api/holidays/me', {
    method: 'PUT', body: JSON.stringify({ themeId: active.id, dismiss: true }),
  });
  holidayDialogOpen.value = false;
  await nextTick();
  expect(toast.custom).toHaveBeenCalledTimes(1);
});

it('учитывает просмотр на другом устройстве, смену праздника и выход из аккаунта', async () => {
  holidayState.value = { ...state, welcomeSeen: true };
  const { staff } = mount();
  await nextTick();
  expect(toast.custom).not.toHaveBeenCalled();
  holidayState.value = { ...state, active: { ...active, id: crypto.randomUUID() } };
  await nextTick();
  const stale = notification();
  staff.value = null;
  await nextTick();
  stale.onConfigure();
  stale.onShown();
  expect(holidayDialogOpen.value).toBe(false);
  expect(req).not.toHaveBeenCalled();
  expect(toast.dismiss).toHaveBeenCalledOnce();
});

it('не приглашает включать скрытое оформление, не показывает уведомление без праздника', async () => {
  mount();
  holidayState.value = { ...state, active: null };
  await nextTick();
  holidayState.value = { ...state, active: { ...active, defaults: { ...active.defaults, mode: 'off' } } };
  await nextTick();
  expect(toast.custom).not.toHaveBeenCalled();
  holidayState.value = state;
  await nextTick();
  expect(toast.custom).toHaveBeenCalledOnce();
});

it('не повторяет уведомление, если его уже увидели в соседней вкладке', async () => {
  const channel = { onmessage: () => {}, postMessage: vi.fn(), close: vi.fn() };
  vi.stubGlobal('BroadcastChannel', vi.fn(function () { return channel; }));
  visibility.value = 'hidden';
  holidayState.value = state;
  mount();
  channel.onmessage();
  visibility.value = 'visible';
  await nextTick();
  expect(toast.custom).not.toHaveBeenCalled();
  expect(req).not.toHaveBeenCalled();
});
