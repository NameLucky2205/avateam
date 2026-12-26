// Клиент API напоминаний об обновлении документации в задаче и релизе (GitLab #434).
import { req } from '../http';

export interface DocToUpdateInput {
  wikiPageId?: number | null;
  title?: string;
  updated?: boolean;
}

export interface DocToUpdateItem {
  id: number;
  wikiPageId: number | null;
  title: string;
  updated: boolean;
  updatedBy: number | null;
  updatedByName: string | null;
  updatedAt: string | null;
  wikiVisible: boolean;
}

export interface TaskDocsReminderResult {
  recordId: number;
  needsDocsUpdate: boolean;
  docsToUpdate: DocToUpdateItem[];
  pendingCount: number;
  canEdit: boolean;
}

export interface ReleaseDocReminderTask {
  recordId: number;
  key: string;
  title: string;
  closed: boolean;
  updated: boolean;
}

export interface ReleaseDocReminderEntry {
  wikiPageId: number | null;
  title: string;
  allUpdated: boolean;
  pendingTasksCount: number;
  totalTasksCount: number;
  wikiVisible: boolean;
  tasks: ReleaseDocReminderTask[];
}

export interface ReleaseDocsRemindersResult {
  boardId: number;
  releaseId: number;
  pendingCount: number;
  totalCount: number;
  items: ReleaseDocReminderEntry[];
}

export const devDocsReminderApi = {
  get: (recordId: number) =>
    req<TaskDocsReminderResult>(`/api/dev/tasks/${recordId}/docs-reminder`),
  save: (recordId: number, docsToUpdate: DocToUpdateInput[]) =>
    req<TaskDocsReminderResult>(`/api/dev/tasks/${recordId}/docs-reminder`, {
      method: 'PATCH',
      body: JSON.stringify({ docsToUpdate }),
    }),
  ofRelease: (boardId: number) =>
    req<ReleaseDocsRemindersResult>(`/api/dev/releases/${boardId}/docs-reminders`),
};
