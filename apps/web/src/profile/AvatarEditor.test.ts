// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
vi.mock('../auth', () => ({ applyAvatarChange: vi.fn() }));
vi.mock('./user-avatar-api', () => ({ userAvatarApi: { upload: vi.fn(), remove: vi.fn() } }));
vi.mock('./UserAvatar.vue', () => ({ default: { props: ['userId', 'name', 'avatarUrl'], template: '<span data-current-avatar>{{ name }}</span>' } }));
import { applyAvatarChange } from '../auth';
import { userAvatarApi } from './user-avatar-api';
import type { AvatarProfile } from './user-avatar-state';
import AvatarEditor from './AvatarEditor.vue';

const createUrl = vi.fn(); const revokeUrl = vi.fn();
const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl });
});
afterAll(() => {
  if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate); else Reflect.deleteProperty(URL, 'createObjectURL');
  if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke); else Reflect.deleteProperty(URL, 'revokeObjectURL');
});
const profile = (id = 1): AvatarProfile => ({ userId: id, avatarUrl: `/api/users/${id}/avatar`, avatarVersion: 2 });
let app: App | undefined; let host: HTMLDivElement | undefined;
const changed = vi.fn(); const busy = vi.fn();
const flush = async () => { await new Promise((done) => setTimeout(done, 0)); await nextTick(); };
function mount(avatarUrl: string | null = null) {
  const props = reactive({ userId: 1, name: 'Анна', avatarUrl, avatarVersion: 1, disabled: false });
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ setup: () => () => h(AvatarEditor, { ...props, onChanged: changed, onBusy: busy }) });
  app.mount(host); return props;
}
async function loadImage(width = 600, height = 400) {
  const img = host!.querySelector<HTMLImageElement>('img')!;
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: width });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: height });
  img.dispatchEvent(new Event('load')); await nextTick();
}
async function select(file: File, decode = true) {
  const input = host!.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  input.dispatchEvent(new Event('change', { bubbles: true })); await nextTick();
  if (decode && host!.querySelector('img')) await loadImage();
}
function button(text: string) {
  return Array.from(host!.querySelectorAll<HTMLButtonElement>('button')).find((el) => el.textContent?.trim() === text)!;
}
beforeEach(() => {
  vi.clearAllMocks(); createUrl.mockReturnValue('blob:selected-preview');
  vi.mocked(userAvatarApi.upload).mockResolvedValue(profile());
  vi.mocked(userAvatarApi.remove).mockResolvedValue({ userId: 1, avatarUrl: null, avatarVersion: 3 });
});
afterEach(() => { app?.unmount(); app = undefined; host?.remove(); host = undefined; });

describe('изменение фото пользователя', () => {
  it('выбранное фото сначала показывает локально и сохраняет только отдельной кнопкой', async () => {
    mount(); const file = new File(['image'], 'photo.png', { type: 'image/png' });
    await select(file);
    expect(userAvatarApi.upload).not.toHaveBeenCalled();
    expect(host?.querySelector('img')?.getAttribute('src')).toBe('blob:selected-preview');
    expect(host?.textContent).toContain('Фото ещё не сохранено');
    button('Сохранить фото').click(); await flush();
    expect(userAvatarApi.upload).toHaveBeenCalledWith(1, file, { centerX: .5, centerY: .5, zoom: 1 });
    expect(applyAvatarChange).toHaveBeenCalledWith(profile());
    expect(changed).toHaveBeenCalledWith(profile());
    expect(revokeUrl).toHaveBeenCalledWith('blob:selected-preview');
    expect(host?.textContent).toContain('Фото сохранено');
    expect(busy.mock.calls.map(([value]) => value)).toEqual([true, false]);
  });

  it.each([
    ['SVG', () => new File(['<svg/>'], 'photo.svg', { type: 'image/svg+xml' }), 'JPEG, PNG, WebP или GIF'],
    ['больше 5 МБ', () => new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' }), 'не больше 5 МБ'],
  ])('не принимает файл %s', async (_name, file, message) => {
    mount(); await select(file());
    expect(host?.querySelector('[role=alert]')?.textContent).toContain(message);
    expect(host?.querySelector('img')).toBeNull();
    expect(userAvatarApi.upload).not.toHaveBeenCalled();
  });

  it('отмена выбора освобождает предпросмотр без изменения сохранённого фото', async () => {
    mount('/api/users/1/avatar'); await select(new File(['image'], 'photo.gif', { type: 'image/gif' }));
    button('Отменить выбор').click(); await nextTick();
    expect(revokeUrl).toHaveBeenCalledWith('blob:selected-preview');
    expect(host?.querySelector('img')).toBeNull();
    expect(host?.querySelector('[data-current-avatar]')).not.toBeNull();
    expect(userAvatarApi.upload).not.toHaveBeenCalled();
    expect(userAvatarApi.remove).not.toHaveBeenCalled();
  });

  it('ошибка загрузки сохраняет выбор для повторной отправки', async () => {
    vi.mocked(userAvatarApi.upload).mockRejectedValueOnce(new Error('Нет связи. Повторите попытку.'));
    mount(); await select(new File(['image'], 'photo.webp', { type: 'image/webp' }));
    button('Сохранить фото').click(); await flush();
    expect(host?.querySelector('[role=alert]')?.textContent).toContain('Нет связи');
    expect(host?.querySelector('img')).not.toBeNull();
    expect(applyAvatarChange).not.toHaveBeenCalled();
    button('Сохранить фото').click(); await flush();
    expect(userAvatarApi.upload).toHaveBeenCalledTimes(2);
    expect(host?.textContent).toContain('Фото сохранено');
  });

  it('удаление фото сразу обновляет профиль и убирает действие повторного удаления', async () => {
    mount('/api/users/1/avatar'); button('Удалить фото').click(); await flush();
    const removed = { userId: 1, avatarUrl: null, avatarVersion: 3 };
    expect(userAvatarApi.remove).toHaveBeenCalledWith(1);
    expect(applyAvatarChange).toHaveBeenCalledWith(removed);
    expect(changed).toHaveBeenCalledWith(removed);
    expect(button('Удалить фото')).toBeUndefined();
    expect(host?.textContent).toContain('Фото удалено');
  });

  it('поздний ответ после смены пользователя не подменяет фото новой карточки', async () => {
    let resolve!: (value: AvatarProfile) => void;
    vi.mocked(userAvatarApi.upload).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const props = mount(); await select(new File(['image'], 'photo.png', { type: 'image/png' }));
    button('Сохранить фото').click(); await nextTick();
    props.userId = 2; props.name = 'Олег'; await nextTick();
    resolve(profile(1)); await flush();
    expect(applyAvatarChange).not.toHaveBeenCalled(); expect(changed).not.toHaveBeenCalled();
    expect(host?.querySelector('[data-current-avatar]')?.textContent).toBe('Олег');
    expect(host?.textContent).not.toContain('Фото сохранено');
    expect(host?.querySelector('img')).toBeNull();
  });

  it('не сохраняет файл до успешного чтения изображения', async () => {
    mount(); await select(new File(['image'], 'photo.png', { type: 'image/png' }), false);
    expect(button('Сохранить фото').disabled).toBe(true);
    button('Сохранить фото').click(); expect(userAvatarApi.upload).not.toHaveBeenCalled();
    await loadImage();
    expect(button('Сохранить фото').disabled).toBe(false);
  });

  it('передаёт выбранный масштаб и положение кадра вместе с исходным файлом', async () => {
    mount(); const file = new File(['image'], 'photo.png', { type: 'image/png' }); await select(file);
    const zoom = host!.querySelector<HTMLInputElement>('input[type=range]')!;
    zoom.value = '2'; zoom.dispatchEvent(new Event('input', { bubbles: true })); await nextTick();
    host!.querySelector('[aria-label="Область кадрирования фото"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await nextTick(); button('Сохранить фото').click(); await flush();
    const [userId, uploaded, crop] = vi.mocked(userAvatarApi.upload).mock.calls[0]!;
    expect(userId).toBe(1); expect(uploaded).toBe(file); expect(crop?.zoom).toBe(2); expect(crop!.centerX).toBeLessThan(.5);
  });
});
