import { req } from '../http';

export interface RecordViewer {
  userId: number;
  name: string;
  avatarUrl: string | null;
  avatarVersion?: number;
  enteredAt: string;
  lastSeenAt: string;
}
export interface RecordPresenceSnapshot {
  viewers: RecordViewer[];
  serverTime: string;
}
export interface RecordVisit extends RecordViewer {
  id: string;
  leftAt: string | null;
  active: boolean;
}
export interface RecordVisitPage {
  items: RecordVisit[];
  nextCursor: string | null;
}

/**
 * Записи, удалённые в текущей вкладке: при последующем размонтировании карточки
 * пропускаем POST /presence/leave, чтобы не дергать уже удалённый ресурс (C3A-6).
 */
const deletedRecordIds = new Set<number>();

export function markRecordPresenceDeleted(recordId: number): void {
  deletedRecordIds.add(recordId);
  setTimeout(() => { deletedRecordIds.delete(recordId); }, 60_000);
}

export function clearDeletedRecordPresence(recordId?: number): void {
  if (recordId == null) deletedRecordIds.clear();
  else deletedRecordIds.delete(recordId);
}

export const recordPresenceApi = {
  touch: (recordId: number, visitId: string, signal: AbortSignal) => {
    deletedRecordIds.delete(recordId);
    return req<RecordPresenceSnapshot>(
      `/api/records/${recordId}/presence`,
      { method: 'POST', body: JSON.stringify({ visitId }), signal },
      { timeoutMs: 10_000 },
    );
  },
  leave: (recordId: number, visitId: string) => {
    if (deletedRecordIds.has(recordId)) {
      return Promise.resolve({ ok: true as const });
    }
    return req<{ ok: true }>(
      `/api/records/${recordId}/presence/leave`,
      { method: 'POST', body: JSON.stringify({ visitId }), keepalive: true },
      { timeoutMs: 5_000 },
    );
  },
  visits: (recordId: number, before: string | null, signal: AbortSignal) => req<RecordVisitPage>(
    `/api/records/${recordId}/visits?limit=30${before ? `&before=${encodeURIComponent(before)}` : ''}`,
    { signal }, { timeoutMs: 10_000 },
  ),
};
