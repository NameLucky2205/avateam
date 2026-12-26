import { req } from '../http';
import type { AvatarProfile } from './user-avatar-state';
import type { AvatarCrop } from '@avateam/shared';
import { t } from '@/i18n';

export const userAvatarApi = {
  upload: (userId: number, file: File, crop?: AvatarCrop) => req<AvatarProfile>(`/api/users/${userId}/avatar${crop ? `?${new URLSearchParams({ centerX: String(crop.centerX), centerY: String(crop.centerY), zoom: String(crop.zoom) })}` : ''}`, {
    method: 'PUT', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' },
  }, { timeoutMs: 30_000, timeoutMessage: t('Фото загружается слишком долго. Повторите попытку.') }),
  remove: (userId: number) => req<AvatarProfile>(`/api/users/${userId}/avatar`, { method: 'DELETE' }),
};
