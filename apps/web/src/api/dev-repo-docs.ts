// Клиент API зеркала документации из Git-репозитория в вики проекта (GitLab #435).
import { req } from '../http';

export interface RepoDocFileMeta {
  id: number;
  mountId: number;
  filePath: string;
  title: string;
  blobUrl: string;
  commitSha: string | null;
  updatedAt: string;
}

export interface RepoDocFileDetail extends RepoDocFileMeta {
  projectId: number;
  contentMd: string;
  repoUrl: string;
  branch: string;
  docsPath: string;
  readOnly: true;
}

export interface RepoDocTreeNode {
  kind: 'dir' | 'file';
  name: string;
  path: string;
  fileId?: number;
  title?: string;
  blobUrl?: string;
  children?: RepoDocTreeNode[];
}

export interface RepoDocMount {
  id: number;
  projectId: number;
  repoUrl: string;
  branch: string;
  docsPath: string;
  lastSyncedSha: string | null;
  lastSyncedAt: string | null;
  createdBy: number | null;
  createdAt: string;
  fileCount: number;
  files: RepoDocFileMeta[];
  tree: RepoDocTreeNode[];
}

export interface ProjectRepoDocsResult {
  projectId: number;
  canManage: boolean;
  mounts: RepoDocMount[];
}

export interface CreateRepoDocMountPayload {
  projectId: number;
  repoUrl: string;
  branch?: string;
  docsPath?: string;
  syncNow?: boolean;
}

export interface RepoDocSyncResult {
  mountId: number;
  syncedCount: number;
  removedCount: number;
  lastSyncedSha: string | null;
  lastSyncedAt: string;
}

export const devRepoDocsApi = {
  listProject: (projectId: number) =>
    req<ProjectRepoDocsResult>(`/api/dev/repo-docs/projects/${projectId}`),
  getFile: (fileId: number) =>
    req<RepoDocFileDetail>(`/api/dev/repo-docs/files/${fileId}`),
  createMount: (body: CreateRepoDocMountPayload) =>
    req<{ mount: RepoDocMount; sync: RepoDocSyncResult | null; syncError: string | null }>(
      '/api/dev/repo-docs/mounts',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  syncMount: (mountId: number) =>
    req<RepoDocSyncResult>(`/api/dev/repo-docs/mounts/${mountId}/sync`, {
      method: 'POST',
    }),
  deleteMount: (mountId: number) =>
    req<{ ok: true }>(`/api/dev/repo-docs/mounts/${mountId}`, {
      method: 'DELETE',
    }),
};
