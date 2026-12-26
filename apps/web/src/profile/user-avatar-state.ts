import { reactive, ref } from 'vue';
import { t } from '@/i18n';

export interface AvatarProfile {
  userId: number;
  avatarUrl: string | null;
  avatarVersion: number;
}

const profiles = reactive(new Map<number, AvatarProfile>());
export const avatarSession = ref(0);
const images = new Map<string, Promise<string>>();
const objectUrls = new Set<string>();

export function rememberUserAvatar(profile: AvatarProfile): void {
  if (!Number.isSafeInteger(profile.userId) || profile.userId <= 0
    || !Number.isSafeInteger(profile.avatarVersion) || profile.avatarVersion < 0) return;
  const previous = profiles.get(profile.userId);
  // Ответ старого опроса присутствия не должен возвращать удалённое фото.
  if (previous && previous.avatarVersion > profile.avatarVersion) return;
  profiles.set(profile.userId, { ...profile });
}

export function userAvatarProfile(userId: number): AvatarProfile | undefined {
  return profiles.get(userId);
}

export function resetUserAvatars(): void {
  avatarSession.value += 1;
  profiles.clear();
  images.clear();
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls.clear();
}

export function isUserAvatarUrl(userId: number, url: string): boolean {
  return new RegExp(`^/api/users/${userId}/avatar\\?v=[a-f0-9]{64}$`).test(url);
}

/** Один запрос на фото для всех карточек; приватные URL живут только до выхода. */
export function loadUserAvatar(url: string, load: () => Promise<Blob>, version = 0): Promise<string> {
  const key = `${version}:${url}`;
  const cached = images.get(key);
  if (cached) return cached;
  const session = avatarSession.value;
  const pending = load().then((blob) => {
    if (session !== avatarSession.value) throw new Error(t('Сессия изменилась'));
    if (blob.type !== 'image/jpeg' || blob.size > 64 * 1024) throw new Error(t('Не удалось загрузить фото'));
    const src = URL.createObjectURL(blob);
    objectUrls.add(src);
    return src;
  }).catch((error: unknown) => {
    if (images.get(key) === pending) images.delete(key);
    throw error;
  });
  images.set(key, pending);
  return pending;
}
