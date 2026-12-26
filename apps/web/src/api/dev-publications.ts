// Клиент API пост-релизных публикаций «Что нового» и затронутых статей базы знаний (GitLab #419).
import { req } from '../http';
import type { WikiSpace } from './boards';

export interface TaskKbImpactItem {
  recordId: number;
  wikiPageId: number;
  title: string;
  space: WikiSpace;
  ownerId: number | null;
  ownerName: string | null;
  updateTaskId: number | null;
  updateTask: {
    id: number;
    key: string;
    title: string;
    statusName: string | null;
    closed: boolean;
  } | null;
  updatedAt: string;
}

export interface TaskKbImpactsResult {
  items: TaskKbImpactItem[];
  canManage: boolean;
}

export interface ReleaseKbImpactItem {
  wikiPageId: number;
  title: string;
  space: WikiSpace;
  ownerId: number | null;
  ownerName: string | null;
  tasks: Array<{ id: number; key: string; title: string }>;
  updateTask: {
    id: number;
    key: string;
    title: string;
    statusName: string | null;
    closed: boolean;
  } | null;
  status: 'done' | 'pending' | 'unscheduled';
}

export interface ReleasePublicationRecord {
  id: number;
  releaseId: number;
  draftTitle: string;
  draftBody: string;
  publishedAt: string | null;
  publishedBy: number | null;
  publishedByName: string | null;
  changelogEntryId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReleasePublicationView {
  releaseId: number;
  boardId: number;
  releaseName: string;
  version: string | null;
  status: 'none' | 'draft' | 'published';
  publication: ReleasePublicationRecord | null;
  kbImpacts: ReleaseKbImpactItem[];
  kbStats: {
    total: number;
    done: number;
    pending: number;
    unscheduled: number;
  };
  canManage: boolean;
}

export const devPublicationsApi = {
  taskKbImpacts: (recordId: number) =>
    req<TaskKbImpactsResult>(`/api/dev/tasks/${recordId}/kb-impacts`),
  addTaskKbImpact: (recordId: number, wikiPageId: number) =>
    req<TaskKbImpactsResult>(`/api/dev/tasks/${recordId}/kb-impacts`, {
      method: 'POST',
      body: JSON.stringify({ wikiPageId }),
    }),
  removeTaskKbImpact: (recordId: number, wikiPageId: number) =>
    req<TaskKbImpactsResult>(`/api/dev/tasks/${recordId}/kb-impacts/${wikiPageId}`, {
      method: 'DELETE',
    }),

  getReleasePublication: (boardId: number) =>
    req<ReleasePublicationView>(`/api/dev/releases/${boardId}/publication`),
  saveReleaseDraft: (boardId: number, body: { draftTitle?: string; draftBody?: string }) =>
    req<ReleasePublicationView>(`/api/dev/releases/${boardId}/publication`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  generateReleasePublication: (boardId: number) =>
    req<ReleasePublicationView>(`/api/dev/releases/${boardId}/publication/generate`, {
      method: 'POST',
    }),
  publishReleasePublication: (
    boardId: number,
    body: { draftTitle?: string; draftBody?: string; section?: string; kind?: 'new' | 'fix' },
  ) =>
    req<ReleasePublicationView>(`/api/dev/releases/${boardId}/publication/publish`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
