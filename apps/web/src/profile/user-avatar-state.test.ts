// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isUserAvatarUrl, loadUserAvatar, rememberUserAvatar, resetUserAvatars, userAvatarProfile,
} from './user-avatar-state';

const avatarUrl = `/api/users/7/avatar?v=${'a'.repeat(64)}`;
const photo = () => new Blob(['jpeg'], { type: 'image/jpeg' });

beforeEach(() => {
  resetUserAvatars();
  vi.restoreAllMocks();
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:avatar');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

describe('приватные фотографии пользователей', () => {
  it('старый ответ присутствия не возвращает удалённый аватар', () => {
    rememberUserAvatar({ userId: 7, avatarUrl: null, avatarVersion: 3 });
    rememberUserAvatar({ userId: 7, avatarUrl, avatarVersion: 2 });
    expect(userAvatarProfile(7)?.avatarUrl).toBeNull();
  });

  it('разрешает только адрес фотографии нужного пользователя на своём сервере', () => {
    expect(isUserAvatarUrl(7, avatarUrl)).toBe(true);
    expect(isUserAvatarUrl(8, avatarUrl)).toBe(false);
    expect(isUserAvatarUrl(7, `https://example.com${avatarUrl}`)).toBe(false);
    expect(isUserAvatarUrl(7, '/api/users/7/avatar?v=wrong')).toBe(false);
    expect(isUserAvatarUrl(7, `${avatarUrl}&token=secret`)).toBe(false);
  });

  it('несколько карточек загружают одну фотографию одним запросом', async () => {
    const load = vi.fn().mockResolvedValue(photo());
    expect(await Promise.all([loadUserAvatar(avatarUrl, load), loadUserAvatar(avatarUrl, load)]))
      .toEqual(['blob:avatar', 'blob:avatar']);
    expect(load).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('выход удаляет метаданные и освобождает URL приватных фотографий', async () => {
    rememberUserAvatar({ userId: 7, avatarUrl, avatarVersion: 1 });
    await loadUserAvatar(avatarUrl, async () => photo());
    resetUserAvatars();
    expect(userAvatarProfile(7)).toBeUndefined();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:avatar');
  });

  it('поздний ответ после выхода не создаёт фотографию в новой сессии', async () => {
    let resolve: (value: Blob) => void = () => {};
    const pending = loadUserAvatar(avatarUrl, () => new Promise<Blob>((done) => { resolve = done; }));
    resetUserAvatars();
    resolve(photo());
    await expect(pending).rejects.toThrow('Сессия изменилась');
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('ошибка фотографии не запрещает следующий запрос', async () => {
    await expect(loadUserAvatar(avatarUrl, async () => { throw new Error('Обрыв связи'); })).rejects.toThrow('Обрыв связи');
    expect(await loadUserAvatar(avatarUrl, async () => photo())).toBe('blob:avatar');
  });

  it('возврат прежней фотографии с новой версией не использует ответ старого запроса', async () => {
    const oldResponse = vi.fn().mockResolvedValue(photo());
    await loadUserAvatar(avatarUrl, oldResponse, 1);
    const restored = vi.fn().mockResolvedValue(photo());
    await loadUserAvatar(avatarUrl, restored, 3);
    expect(restored).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
  });

  it('не показывает ответ с неожиданным форматом или размером', async () => {
    await expect(loadUserAvatar(avatarUrl, async () => new Blob(['<svg/>'], { type: 'image/svg+xml' })))
      .rejects.toThrow('Не удалось загрузить фото');
    await expect(loadUserAvatar(avatarUrl, async () => new Blob([new Uint8Array(65 * 1024)], { type: 'image/jpeg' })))
      .rejects.toThrow('Не удалось загрузить фото');
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
