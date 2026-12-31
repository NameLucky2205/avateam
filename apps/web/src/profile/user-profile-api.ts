import { req } from '../http';
import type { AvatarDisplaySize, Locale } from '@avateam/shared';

export interface OwnProfile {
  id: number;
  login: string;
  name: string;
  surname: string;
  email: string | null;
  description: string;
  phone: string;
  jobTitle: string;
  department: string;
  avatarDisplaySize: AvatarDisplaySize;
  avatarUrl: string | null;
  avatarVersion: number;
  locale?: Locale | null;
}

export interface OwnProfilePatch {
  name?: string;
  surname?: string;
  email?: string | null;
  description?: string;
  phone?: string;
  jobTitle?: string;
  department?: string;
  locale?: Locale | null;
  currentPassword?: string;
}

export const userProfileApi = {
  get: (signal?: AbortSignal) => req<OwnProfile>('/api/auth/profile', { signal }, { timeoutMs: 15_000 }),
  update: (body: OwnProfilePatch, signal?: AbortSignal) => req<OwnProfile>('/api/auth/profile', {
    method: 'PATCH', body: JSON.stringify(body), signal,
  }, { timeoutMs: 20_000 }),
};
