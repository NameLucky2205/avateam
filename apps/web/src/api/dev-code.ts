// Экран «Код и выкладка» проекта (GitLab #394). Ответ собирает apps/api/src/dev/code-path.ts.
import { req } from '../http';

export interface CodeTask {
  id: number;
  title: string;
  taskKey: string | null;
  statusKey: string | null;
  statusName: string | null;
  open: boolean;
  blockers: number;
}
interface CodeRow {
  repoId: number;
  url: string;
  taskIds: number[];
  /** За кодом нет ни одной задачи. */
  orphan: boolean;
  author: string | null;
  /** Коммит, которым код привязывают к задаче; null — привязать нечем или нельзя. */
  head: { url: string; title: string } | null;
}
export interface CodeBranch extends CodeRow {
  name: string;
  commits: number;
  moreCommits: boolean;
  since: string;
  lastPushAt: string;
}
export interface CodeMr extends CodeRow {
  iid: number;
  title: string;
  state: 'opened' | 'draft' | 'merged' | 'closed';
  source: string;
  target: string;
  reviewers: string[];
  since: string;
  release: boolean;
  build: { status: string; url: string } | null;
}
export interface CodeBuild {
  id: number;
  repoId: number;
  url: string;
  ref: string;
  mrIid: number | null;
  status: string;
  since: string;
  lost: boolean;
  jobs: Array<{ name: string; status: string; runner: string | null }>;
  taskIds: number[];
  orphan: boolean;
}
export interface CodeDeployment {
  id: number;
  repoId: number;
  environment: string;
  stageId: number | null;
  status: string;
  ref: string;
  sha: string;
  url: string;
  at: string;
  rollback: boolean;
  taskIds: number[];
}
export interface CodeStageTarget {
  repoId: number;
  branch: string;
  environment: string;
  current: CodeDeployment | null;
  latest: CodeDeployment | null;
}
export interface CodeList<T> { total: number; items: T[] }
export interface CodeStage {
  id: number;
  name: string;
  kind: 'test' | 'preprod' | 'prod';
  targets: CodeStageTarget[];
  tasks: Array<{ id: number; at: string }>;
  tasksTotal: number;
  /** null — неизвестно: выкладок ещё не было. */
  waiting: CodeList<CodeMr> | null;
}

export interface CodePath {
  projectId: number;
  name: string;
  taskKey: string | null;
  codeMode: 'gitlab' | 'external' | 'none' | null;
  externalUrl: string;
  repos: Array<{ id: number; name: string; url: string; defaultBranch: string | null }>;
  scheme: 'none' | 'off' | 'on';
  /** Продукт, чья схема показана; null или нет поля — схема своя или её нет (GitLab #386). */
  schemeProduct?: { id: number; title: string } | null;
  canManage: boolean;
  tasks: CodeTask[];
  branches: CodeList<CodeBranch>;
  mrs: CodeList<CodeMr>;
  builds: CodeList<CodeBuild>;
  stages: CodeStage[];
  history: CodeList<CodeDeployment> | null;
  stats: { days: number; deployments: number; rollbacks: number; failed: number; reviewHours: number | null; toProdHours: number | null } | null;
  link: { lastEventAt: string | null; pending: number | null; failed: number | null; apiToken: boolean | null } | null;
  journalSince: string | null;
}

export const devCodeApi = {
  read: (projectId: number) => req<CodePath>(`/api/dev/code?projectId=${projectId}`),
};
