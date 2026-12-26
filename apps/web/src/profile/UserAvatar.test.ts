// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref({ id: 1 }) }));
vi.mock('../http', () => ({ req: vi.fn() }));
vi.mock('@/components/ui/avatar', () => ({
  Avatar: { template: '<span><slot /></span>' },
  AvatarFallback: { template: '<span><slot /></span>' },
  AvatarImage: { props: ['src', 'alt'], template: '<img :src="src" :alt="alt" />' },
}));
import { currentUser } from '../auth';
import { req } from '../http';
import UserAvatar from './UserAvatar.vue';
import { rememberUserAvatar, resetUserAvatars } from './user-avatar-state';

const avatarUrl = `/api/users/7/avatar?v=${'a'.repeat(64)}`;
const displayName = 'Алексей Лебедев';
let app: App | undefined;
let host: HTMLDivElement;
async function flush() { await new Promise((done) => setTimeout(done, 0)); await nextTick(); }
async function mount(url = avatarUrl) {
  app = createApp(UserAvatar, { userId: 7, name: displayName, avatarUrl: url, avatarVersion: 1 });
  app.mount(host); await flush();
}
beforeEach(() => {
  resetUserAvatars(); vi.restoreAllMocks(); vi.clearAllMocks();
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:avatar');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  currentUser.value = { id: 1 } as typeof currentUser.value;
  vi.mocked(req).mockResolvedValue(new Blob(['jpeg'], { type: 'image/jpeg' }));
  host = document.createElement('div'); document.body.append(host);
});
afterEach(() => { app?.unmount(); app = undefined; host.remove(); });

it('показывает загруженное фото через защищённый запрос и локальный URL', async () => {
  await mount();
  expect(req).toHaveBeenCalledWith(avatarUrl, { redirect: 'error', cache: 'no-store' }, { timeoutMs: 10_000 }, 'blob');
  expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:avatar');
  expect(host.querySelector('img')?.getAttribute('alt')).toBe('Алексей Лебедев');
});

it('удаление фото обновляет уже открытые карточки', async () => {
  await mount();
  rememberUserAvatar({ userId: 7, avatarUrl: null, avatarVersion: 2 });
  await flush();
  expect(host.querySelector('img')).toBeNull();
  expect(host.textContent).toContain('АЛ');
});

it('повторная загрузка прежнего фото после устаревшего ответа запрашивает новую версию', async () => {
  vi.mocked(req).mockRejectedValueOnce(new Error('Фото уже изменилось'));
  await mount();
  expect(host.querySelector('img')).toBeNull();
  rememberUserAvatar({ userId: 7, avatarUrl, avatarVersion: 3 });
  await flush();
  expect(req).toHaveBeenCalledTimes(2);
  expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:avatar');
});

it('при ошибке загрузки сохраняет инициалы', async () => {
  vi.mocked(req).mockRejectedValue(new Error('Сеть недоступна'));
  await mount();
  expect(host.querySelector('img')).toBeNull();
  expect(host.textContent).toContain('АЛ');
});

it('не отправляет авторизацию на посторонний адрес', async () => {
  await mount(`https://example.com${avatarUrl}`);
  expect(req).not.toHaveBeenCalled();
  expect(host.querySelector('img')).toBeNull();
});

it('выход из сессии сразу убирает показанную фотографию', async () => {
  await mount();
  currentUser.value = null; resetUserAvatars(); await flush();
  expect(host.querySelector('img')).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:avatar');
});

it('размер задаётся местом отображения, а сохранённый раньше выбор его не переопределяет', async () => {
  const contextClass = ref('size-7');
  app = createApp({ setup: () => () => h(UserAvatar, { userId: 7, name: displayName, class: contextClass.value }) });
  app.mount(host); await flush();
  const avatar = host.firstElementChild as HTMLElement;
  expect(avatar.classList.contains('size-7')).toBe(true);
  expect(avatar.style.width).toBe(''); expect(avatar.style.height).toBe('');
  currentUser.value = { ...currentUser.value!, avatarDisplaySize: 'large' }; await flush();
  expect(avatar.style.width).toBe(''); expect(avatar.classList.contains('size-7')).toBe(true);
  contextClass.value = 'size-8'; await flush();
  expect(avatar.classList.contains('size-8')).toBe(true);
  expect(avatar.classList.contains('size-7')).toBe(false);
  currentUser.value = { ...currentUser.value!, avatarDisplaySize: 'small' }; await flush();
  expect(avatar.style.width).toBe(''); expect(avatar.classList.contains('size-8')).toBe(true);
});

it('фиксированный предпросмотр фото не меняется от личного размера интерфейса', async () => {
  app = createApp(UserAvatar, { userId: 7, name: displayName, fixedSize: 80 }); app.mount(host); await flush();
  currentUser.value = { ...currentUser.value!, avatarDisplaySize: 'large' }; await flush();
  expect((host.firstElementChild as HTMLElement).style.width).toBe('80px');
});
