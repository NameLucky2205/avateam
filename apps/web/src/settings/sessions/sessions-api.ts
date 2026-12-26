// «Активные сессии» (жучок №233): свои входы и их завершение.
// Права и журнал — на сервере (apps/api/src/auth/session-admin.ts).
import { req } from '../../http';

export interface ActiveSession {
  id: number;
  createdAt: string;
  lastActiveAt: string | null;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

export function listMySessions(): Promise<ActiveSession[]> {
  return req<ActiveSession[]>('/api/auth/sessions');
}

export function revokeMySession(id: number): Promise<{ revoked: true }> {
  return req<{ revoked: true }>(`/api/auth/sessions/${id}`, { method: 'DELETE' });
}

export function revokeMyOtherSessions(): Promise<{ revoked: number }> {
  return req<{ revoked: number }>('/api/auth/sessions/revoke-others', { method: 'POST' });
}

export function revokeUserSessions(userId: number): Promise<{ revoked: number }> {
  return req<{ revoked: number }>(`/api/admin/users/${userId}/sessions/revoke`, { method: 'POST' });
}
