// Зеркало документации из Git-репозитория в вики проекта (только чтение, GitLab #435).
//
// Источник истины — Git-репозиторий. ERP хранит настройки подключения (dev_repo_doc_mounts)
// и синхронизированный снимок Markdown-файлов (dev_repo_doc_files) со ссылкой на исходник
// в GitLab (blob_url). Любые попытки править зеркальные файлы через API отклоняются.
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { log } from '../logger.js';
import { runWithActorPermissions } from '../permission-context.js';
import { isManagerRole } from '../record-rights.js';
import type { Viewer } from '../records.js';
import { httpError } from './intake-common.js';
import { assertProjectAccess } from './project-access.js';
import { t } from '@avateam/shared';

function originOfHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Токен GITLAB_TOKEN уходит только на доверенный origin (GITLAB_URL).
 * В production без заданного GITLAB_URL — fail-closed (false).
 */
export function isTrustedRepoDocsGitLabBaseUrl(baseUrl: string, trustedUrl = process.env.GITLAB_URL): boolean {
  const targetOrigin = originOfHttpUrl(baseUrl);
  if (!targetOrigin) return false;
  const configured = (trustedUrl || '').trim();
  if (!configured) return process.env.NODE_ENV !== 'production';
  const trustedOrigin = originOfHttpUrl(configured);
  return trustedOrigin !== null && targetOrigin === trustedOrigin;
}

const lg = log('repo-docs');

export const MAX_REPO_URL_LEN = 1000;
export const MAX_BRANCH_LEN = 250;
export const MAX_DOCS_PATH_LEN = 500;
export const MAX_REPO_DOC_FILES = 200;
export const MAX_REPO_DOC_BYTES = 512 * 1024;
const TREE_PER_PAGE = 100;
const TREE_MAX_PAGES = 10;

const MARKDOWN_EXT_RE = /\.(md|mdx|markdown)$/i;
const INVALID_BRANCH_RE = /[\s~^:?*[\\\x00-\x1f\x7f]|\.\./;

export interface ParsedGitLabRepoUrl {
  baseUrl: string;
  projectPath: string;
  normalizedUrl: string;
}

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

export interface CreateRepoDocMountInput {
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

export interface GitLabTreeEntry {
  id?: string;
  name: string;
  type: 'tree' | 'blob' | string;
  path: string;
}

export interface GitLabFilePayload {
  file_path?: string;
  content?: string;
  encoding?: string;
  last_commit_id?: string;
  commit_id?: string;
  blob_id?: string;
}

export interface RepoDocsGitLabDeps {
  getToken?: () => string;
  isTrustedOrigin?: (baseUrl: string) => boolean;
  fetchTree?: (baseUrl: string, projectPath: string, docsPath: string, branch: string, token: string) => Promise<GitLabTreeEntry[]>;
  fetchFile?: (baseUrl: string, projectPath: string, filePath: string, branch: string, token: string) => Promise<GitLabFilePayload>;
}

/** Единая ошибка попытки редактировать зеркало документации из репозитория. */
export function assertRepoDocNotEditable(): never {
  throw Object.assign(
    httpError(403, 'Документация из репозитория доступна только для чтения: источник истины — Git-репозиторий'),
    { code: 'repo_doc_readonly' },
  );
}

/** Разбор и строгая валидация URL репозитория GitLab. */
export function parseGitLabRepoUrl(rawUrl: string): ParsedGitLabRepoUrl {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed || trimmed.length > MAX_REPO_URL_LEN) {
    throw httpError(400, 'Укажите корректный URL репозитория GitLab');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw httpError(400, 'Некорректный адрес репозитория GitLab');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw httpError(400, 'Адрес репозитория должен начинаться с https:// или http://');
  }
  if (parsed.username || parsed.password) {
    throw httpError(400, 'Адрес репозитория не должен содержать учётные данные');
  }
  if (parsed.search || parsed.hash) {
    throw httpError(400, 'Укажите чистый URL репозитория без параметров и якорей');
  }
  const projectPath = parsed.pathname
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '');
  if (!projectPath || projectPath.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
    throw httpError(400, 'Укажите полный путь репозитория (например https://git.example.com/group/project)');
  }
  const baseUrl = parsed.origin.replace(/\/+$/, '');
  return {
    baseUrl,
    projectPath,
    normalizedUrl: `${baseUrl}/${projectPath}`,
  };
}

export function normalizeBranch(raw?: string | null): string {
  const branch = (raw ?? 'main').trim() || 'main';
  if (branch.length > MAX_BRANCH_LEN || INVALID_BRANCH_RE.test(branch) || branch.startsWith('/') || branch.endsWith('/')) {
    throw httpError(400, 'Некорректное имя ветки репозитория');
  }
  return branch;
}

export function normalizeDocsPath(raw?: string | null): string {
  const cleaned = (raw ?? 'docs').trim().replace(/^\/+|\/+$/g, '');
  const docsPath = cleaned || 'docs';
  if (
    docsPath.length > MAX_DOCS_PATH_LEN
    || docsPath.includes('\\')
    || /[\x00-\x1f\x7f]/.test(docsPath)
    || docsPath.split('/').some((seg) => !seg || seg === '.' || seg === '..')
  ) {
    throw httpError(400, 'Некорректный путь папки документации (укажите относительный путь вроде docs)');
  }
  return docsPath;
}

export function buildGitLabBlobUrl(
  baseUrl: string,
  projectPath: string,
  branch: string,
  filePath: string,
): string {
  const encodedPath = filePath.split('/').map((s) => encodeURIComponent(s)).join('/');
  return `${baseUrl.replace(/\/+$/, '')}/${projectPath}/-/blob/${encodeURIComponent(branch)}/${encodedPath}`;
}

/** Извлечь заголовок из первого H1 в Markdown (вне блока кода) или имени файла. */
export function extractMarkdownTitle(contentMd: string, filePath: string): string {
  let inFence = false;
  for (const rawLine of String(contentMd ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h1 = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    if (h1 && h1[1]) {
      const cleaned = h1[1].trim();
      if (cleaned) return cleaned.slice(0, 300);
    }
  }
  const baseName = filePath.split('/').pop() ?? filePath;
  return (baseName.replace(MARKDOWN_EXT_RE, '').trim() || baseName).slice(0, 300);
}

/** Построить дерево папок и файлов из плоского списка синхронизированных файлов. */
export function buildRepoDocsTree(files: readonly RepoDocFileMeta[], docsPath: string): RepoDocTreeNode[] {
  const prefix = `${docsPath.replace(/^\/+|\/+$/g, '')}/`;
  const root: RepoDocTreeNode[] = [];

  for (const file of files) {
    const rel = file.filePath.startsWith(prefix) ? file.filePath.slice(prefix.length) : file.filePath;
    const parts = rel.split('/').filter(Boolean);
    if (parts.length === 0) continue;

    let current = root;
    let builtPath = '';
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      builtPath = builtPath ? `${builtPath}/${part}` : part;
      const isFile = i === parts.length - 1;

      if (isFile) {
        current.push({
          kind: 'file',
          name: part,
          path: file.filePath,
          fileId: file.id,
          title: file.title,
          blobUrl: file.blobUrl,
        });
      } else {
        let dir = current.find((n) => n.kind === 'dir' && n.name === part);
        if (!dir) {
          dir = { kind: 'dir', name: part, path: builtPath, children: [] };
          current.push(dir);
        }
        current = dir.children!;
      }
    }
  }

  const sortNodes = (nodes: RepoDocTreeNode[]): void => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
      return (a.title ?? a.name).localeCompare(b.title ?? b.name, 'ru');
    });
    for (const n of nodes) {
      if (n.children) sortNodes(n.children);
    }
  };
  sortNodes(root);
  return root;
}

async function defaultFetchTree(
  baseUrl: string,
  projectPath: string,
  docsPath: string,
  branch: string,
  token: string,
): Promise<GitLabTreeEntry[]> {
  const out: GitLabTreeEntry[] = [];
  for (let page = 1; page <= TREE_MAX_PAGES; page += 1) {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/v4/projects/${encodeURIComponent(projectPath)}/repository/tree`
      + `?path=${encodeURIComponent(docsPath)}&ref=${encodeURIComponent(branch)}`
      + `&recursive=true&per_page=${TREE_PER_PAGE}&page=${page}`;
    const res = await fetch(url, {
      headers: { 'PRIVATE-TOKEN': token },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 404) {
      throw httpError(404, t('Папка «{v0}» или ветка «{v1}» не найдены в репозитории {v2}', { v0: docsPath, v1: branch, v2: projectPath }));
    }
    if (!res.ok) {
      throw httpError(502, t('GitLab ответил {v0} на чтение дерева {v1}/{v2}', { v0: res.status, v1: projectPath, v2: docsPath }));
    }
    const batch = (await res.json()) as GitLabTreeEntry[];
    out.push(...batch);
    if (batch.length < TREE_PER_PAGE) break;
  }
  return out;
}

async function defaultFetchFile(
  baseUrl: string,
  projectPath: string,
  filePath: string,
  branch: string,
  token: string,
): Promise<GitLabFilePayload> {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/v4/projects/${encodeURIComponent(projectPath)}`
    + `/repository/files/${encodeURIComponent(filePath)}?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, {
    headers: { 'PRIVATE-TOKEN': token },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw httpError(502, t('GitLab ответил {v0} на чтение файла {v1}', { v0: res.status, v1: filePath }));
  }
  return (await res.json()) as GitLabFilePayload;
}

function decodeGitLabContent(payload: GitLabFilePayload): string {
  const raw = payload.content ?? '';
  const decoded = payload.encoding === 'base64'
    ? Buffer.from(raw, 'base64').toString('utf8')
    : String(raw);
  const cleaned = decoded.replace(/\x00/g, '');
  if (Buffer.byteLength(cleaned, 'utf8') > MAX_REPO_DOC_BYTES) {
    return `${cleaned.slice(0, MAX_REPO_DOC_BYTES)}\n\n> Файл усечён при синхронизации из-за превышения лимита размера.`;
  }
  return cleaned;
}

async function assertStaff(viewer: Viewer): Promise<void> {
  if (viewer.isStaff === false) {
    throw httpError(403, 'Документация из репозитория доступна только сотрудникам');
  }
}

async function canManageProjectRepoDocs(acc: number, projectId: number, viewer: Viewer): Promise<boolean> {
  if (viewer.isStaff === false) return false;
  if (isManagerRole(viewer.role)) return true;
  const { rows } = await pool.query<{ ownerId: string | null; authorId: string | null }>(
    `SELECT pa.owner_id AS "ownerId", p.author_id AS "authorId"
       FROM records p
       LEFT JOIN project_access pa ON pa.project_id = p.id AND pa.account_id = p.account_id
      WHERE p.account_id = $1 AND p.id = $2 AND p.deleted_at IS NULL`,
    [acc, projectId],
  );
  const row = rows[0];
  if (!row) return false;
  const ownerId = row.ownerId != null ? Number(row.ownerId) : (row.authorId != null ? Number(row.authorId) : null);
  return ownerId != null && ownerId === viewer.userId;
}

async function assertCanManageProjectRepoDocs(acc: number, projectId: number, viewer: Viewer): Promise<void> {
  await assertStaff(viewer);
  await assertProjectAccess(projectId, viewer);
  if (!(await canManageProjectRepoDocs(acc, projectId, viewer))) {
    throw httpError(403, 'Настраивать и синхронизировать документацию из репозитория может администратор или владелец проекта');
  }
}

interface RawMountRow {
  id: string;
  projectId: string;
  repoUrl: string;
  branch: string;
  docsPath: string;
  lastSyncedSha: string | null;
  lastSyncedAt: Date | string | null;
  createdBy: string | null;
  createdAt: Date | string;
}

interface RawFileMetaRow {
  id: string;
  mountId: string;
  filePath: string;
  title: string;
  blobUrl: string;
  commitSha: string | null;
  updatedAt: Date | string;
}

function mapFileMeta(row: RawFileMetaRow): RepoDocFileMeta {
  return {
    id: Number(row.id),
    mountId: Number(row.mountId),
    filePath: row.filePath,
    title: row.title,
    blobUrl: row.blobUrl,
    commitSha: row.commitSha,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

export async function listProjectRepoDocs(projectId: number, viewer: Viewer): Promise<ProjectRepoDocsResult> {
  await assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    await assertProjectAccess(projectId, viewer);
    const acc = await accountId();
    const [mountsRes, canManage] = await Promise.all([
      pool.query<RawMountRow>(
        `SELECT id, project_id AS "projectId", repo_url AS "repoUrl", branch, docs_path AS "docsPath",
                last_synced_sha AS "lastSyncedSha", last_synced_at AS "lastSyncedAt",
                created_by AS "createdBy", created_at AS "createdAt"
           FROM dev_repo_doc_mounts
          WHERE account_id = $1 AND project_id = $2
          ORDER BY id`,
        [acc, projectId],
      ),
      canManageProjectRepoDocs(acc, projectId, viewer),
    ]);

    const mountIds = mountsRes.rows.map((m) => Number(m.id));
    const filesByMount = new Map<number, RepoDocFileMeta[]>();
    if (mountIds.length > 0) {
      const filesRes = await pool.query<RawFileMetaRow>(
        `SELECT id, mount_id AS "mountId", file_path AS "filePath", title, blob_url AS "blobUrl",
                commit_sha AS "commitSha", updated_at AS "updatedAt"
           FROM dev_repo_doc_files
          WHERE account_id = $1 AND mount_id = ANY($2::bigint[])
          ORDER BY file_path`,
        [acc, mountIds],
      );
      for (const r of filesRes.rows) {
        const meta = mapFileMeta(r);
        const list = filesByMount.get(meta.mountId) ?? [];
        list.push(meta);
        filesByMount.set(meta.mountId, list);
      }
    }

    const mounts: RepoDocMount[] = mountsRes.rows.map((m) => {
      const id = Number(m.id);
      const files = filesByMount.get(id) ?? [];
      return {
        id,
        projectId: Number(m.projectId),
        repoUrl: m.repoUrl,
        branch: m.branch,
        docsPath: m.docsPath,
        lastSyncedSha: m.lastSyncedSha,
        lastSyncedAt: m.lastSyncedAt ? new Date(m.lastSyncedAt).toISOString() : null,
        createdBy: m.createdBy != null ? Number(m.createdBy) : null,
        createdAt: new Date(m.createdAt).toISOString(),
        fileCount: files.length,
        files,
        tree: buildRepoDocsTree(files, m.docsPath),
      };
    });

    return { projectId, canManage, mounts };
  });
}

export async function getRepoDocFile(fileId: number, viewer: Viewer): Promise<RepoDocFileDetail> {
  await assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const { rows } = await pool.query<{
      id: string;
      mountId: string;
      projectId: string;
      filePath: string;
      title: string;
      contentMd: string;
      blobUrl: string;
      commitSha: string | null;
      updatedAt: Date | string;
      repoUrl: string;
      branch: string;
      docsPath: string;
    }>(
      `SELECT f.id, f.mount_id AS "mountId", m.project_id AS "projectId",
              f.file_path AS "filePath", f.title, f.content_md AS "contentMd",
              f.blob_url AS "blobUrl", f.commit_sha AS "commitSha", f.updated_at AS "updatedAt",
              m.repo_url AS "repoUrl", m.branch, m.docs_path AS "docsPath"
         FROM dev_repo_doc_files f
         JOIN dev_repo_doc_mounts m ON m.id = f.mount_id AND m.account_id = f.account_id
        WHERE f.account_id = $1 AND f.id = $2`,
      [acc, fileId],
    );
    const row = rows[0];
    if (!row) throw httpError(404, 'Документ из репозитория не найден');
    const projectId = Number(row.projectId);
    // Проверка доступа к проекту: чужой приватный документ не раскрываем.
    try {
      await assertProjectAccess(projectId, viewer);
    } catch {
      throw httpError(404, 'Документ из репозитория не найден');
    }

    return {
      id: Number(row.id),
      mountId: Number(row.mountId),
      projectId,
      filePath: row.filePath,
      title: row.title,
      contentMd: row.contentMd,
      blobUrl: row.blobUrl,
      commitSha: row.commitSha,
      updatedAt: new Date(row.updatedAt).toISOString(),
      repoUrl: row.repoUrl,
      branch: row.branch,
      docsPath: row.docsPath,
      readOnly: true,
    };
  });
}

async function syncMountInternal(
  acc: number,
  mount: { id: number; repoUrl: string; branch: string; docsPath: string },
  deps: RepoDocsGitLabDeps = {},
): Promise<RepoDocSyncResult> {
  const { baseUrl, projectPath } = parseGitLabRepoUrl(mount.repoUrl);
  const token = (deps.getToken ?? (() => (process.env.GITLAB_TOKEN || '').trim()))();
  if (!token) {
    throw httpError(409, 'На сервере не задан GITLAB_TOKEN: синхронизация документации из репозитория недоступна');
  }
  const isTrusted = deps.isTrustedOrigin ?? isTrustedRepoDocsGitLabBaseUrl;
  if (!isTrusted(baseUrl)) {
    throw httpError(409, 'Адрес репозитория не совпадает с доверенным GITLAB_URL: отправка токена запрещена');
  }

  const fetchTree = deps.fetchTree ?? defaultFetchTree;
  const fetchFile = deps.fetchFile ?? defaultFetchFile;

  const treeEntries = await fetchTree(baseUrl, projectPath, mount.docsPath, mount.branch, token);
  const markdownBlobs = treeEntries
    .filter((e) => e.type === 'blob' && MARKDOWN_EXT_RE.test(e.path))
    .slice(0, MAX_REPO_DOC_FILES);

  const syncedFiles: Array<{
    filePath: string;
    title: string;
    contentMd: string;
    blobUrl: string;
    commitSha: string | null;
  }> = [];
  let latestSha: string | null = null;

  for (const blob of markdownBlobs) {
    const filePayload = await fetchFile(baseUrl, projectPath, blob.path, mount.branch, token);
    const contentMd = decodeGitLabContent(filePayload);
    const title = extractMarkdownTitle(contentMd, blob.path);
    const commitSha = (filePayload.last_commit_id || filePayload.commit_id || '').trim() || null;
    if (commitSha && !latestSha) latestSha = commitSha;
    syncedFiles.push({
      filePath: blob.path,
      title,
      contentMd,
      blobUrl: buildGitLabBlobUrl(baseUrl, projectPath, mount.branch, blob.path),
      commitSha,
    });
  }

  const syncedPaths = syncedFiles.map((f) => f.filePath);
  const now = new Date();
  let removedCount = 0;

  await tx(async (c) => {
    for (const f of syncedFiles) {
      await c.query(
        `INSERT INTO dev_repo_doc_files (
           account_id, mount_id, file_path, title, content_md, blob_url, commit_sha, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (mount_id, file_path) DO UPDATE SET
           title      = EXCLUDED.title,
           content_md = EXCLUDED.content_md,
           blob_url   = EXCLUDED.blob_url,
           commit_sha = EXCLUDED.commit_sha,
           updated_at = EXCLUDED.updated_at`,
        [acc, mount.id, f.filePath, f.title, f.contentMd, f.blobUrl, f.commitSha, now],
      );
    }

    const delRes = syncedPaths.length > 0
      ? await c.query(
        `DELETE FROM dev_repo_doc_files
          WHERE account_id = $1 AND mount_id = $2 AND NOT (file_path = ANY($3::text[]))`,
        [acc, mount.id, syncedPaths],
      )
      : await c.query(
        `DELETE FROM dev_repo_doc_files WHERE account_id = $1 AND mount_id = $2`,
        [acc, mount.id],
      );
    removedCount = delRes.rowCount ?? 0;

    await c.query(
      `UPDATE dev_repo_doc_mounts
          SET last_synced_sha = COALESCE($3, last_synced_sha),
              last_synced_at  = $4
        WHERE account_id = $1 AND id = $2`,
      [acc, mount.id, latestSha, now],
    );
  });

  return {
    mountId: mount.id,
    syncedCount: syncedFiles.length,
    removedCount,
    lastSyncedSha: latestSha,
    lastSyncedAt: now.toISOString(),
  };
}

export async function createRepoDocMount(
  input: CreateRepoDocMountInput,
  viewer: Viewer,
  deps: RepoDocsGitLabDeps = {},
): Promise<{ mount: RepoDocMount; sync: RepoDocSyncResult | null; syncError: string | null }> {
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    await assertCanManageProjectRepoDocs(acc, input.projectId, viewer);

    const parsed = parseGitLabRepoUrl(input.repoUrl);
    const branch = normalizeBranch(input.branch);
    const docsPath = normalizeDocsPath(input.docsPath);

    let mountId: number;
    try {
      const res = await pool.query<{ id: string }>(
        `INSERT INTO dev_repo_doc_mounts (account_id, project_id, repo_url, branch, docs_path, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [acc, input.projectId, parsed.normalizedUrl, branch, docsPath, viewer.userId],
      );
      mountId = Number(res.rows[0]!.id);
    } catch (e: unknown) {
      if ((e as { code?: string })?.code === '23505') {
        throw httpError(409, 'Эта папка репозитория уже подключена к проекту');
      }
      throw e;
    }

    let sync: RepoDocSyncResult | null = null;
    let syncError: string | null = null;
    if (input.syncNow !== false) {
      try {
        sync = await syncMountInternal(
          acc,
          { id: mountId, repoUrl: parsed.normalizedUrl, branch, docsPath },
          deps,
        );
      } catch (err) {
        syncError = err instanceof Error ? err.message : 'Не удалось синхронизировать файлы из репозитория';
      }
    }

    const list = await listProjectRepoDocs(input.projectId, viewer);
    const mount = list.mounts.find((m) => m.id === mountId);
    if (!mount) throw httpError(500, 'Не удалось прочитать созданное подключение');
    return { mount, sync, syncError };
  });
}

export async function syncRepoDocMount(
  mountId: number,
  viewer: Viewer,
  deps: RepoDocsGitLabDeps = {},
): Promise<RepoDocSyncResult> {
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const { rows } = await pool.query<{ id: string; projectId: string; repoUrl: string; branch: string; docsPath: string }>(
      `SELECT id, project_id AS "projectId", repo_url AS "repoUrl", branch, docs_path AS "docsPath"
         FROM dev_repo_doc_mounts
        WHERE account_id = $1 AND id = $2`,
      [acc, mountId],
    );
    const row = rows[0];
    if (!row) throw httpError(404, 'Подключение документации репозитория не найдено');
    await assertCanManageProjectRepoDocs(acc, Number(row.projectId), viewer);

    return syncMountInternal(acc, {
      id: Number(row.id),
      repoUrl: row.repoUrl,
      branch: row.branch,
      docsPath: row.docsPath,
    }, deps);
  });
}

export async function deleteRepoDocMount(mountId: number, viewer: Viewer): Promise<{ ok: true }> {
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const { rows } = await pool.query<{ projectId: string }>(
      `SELECT project_id AS "projectId" FROM dev_repo_doc_mounts WHERE account_id = $1 AND id = $2`,
      [acc, mountId],
    );
    const row = rows[0];
    if (!row) throw httpError(404, 'Подключение документации репозитория не найдено');
    await assertCanManageProjectRepoDocs(acc, Number(row.projectId), viewer);

    await pool.query(
      `DELETE FROM dev_repo_doc_mounts WHERE account_id = $1 AND id = $2`,
      [acc, mountId],
    );
    return { ok: true };
  });
}

/**
 * Автоматическая синхронизация подключённых папок документации при push/merge в ветку
 * (вызывается из диспетчера вебхуков GitLab git/dispatch.ts).
 */
export async function syncRepoDocsOnGitEvent(
  event: { repoUrl: string; branch: string; commitSha?: string | null },
  deps: RepoDocsGitLabDeps = {},
): Promise<{ matchedMounts: number; syncedMounts: number }> {
  let normalizedUrl: string;
  try {
    normalizedUrl = parseGitLabRepoUrl(event.repoUrl).normalizedUrl;
  } catch {
    return { matchedMounts: 0, syncedMounts: 0 };
  }
  const branch = (event.branch ?? '').trim();
  if (!branch) return { matchedMounts: 0, syncedMounts: 0 };

  const acc = await accountId();
  const { rows } = await pool.query<{ id: string; repoUrl: string; branch: string; docsPath: string }>(
    `SELECT id, repo_url AS "repoUrl", branch, docs_path AS "docsPath"
       FROM dev_repo_doc_mounts
      WHERE account_id = $1
        AND lower(repo_url) = lower($2)
        AND branch = $3`,
    [acc, normalizedUrl, branch],
  );
  if (rows.length === 0) return { matchedMounts: 0, syncedMounts: 0 };

  let syncedMounts = 0;
  for (const row of rows) {
    try {
      await syncMountInternal(acc, {
        id: Number(row.id),
        repoUrl: row.repoUrl,
        branch: row.branch,
        docsPath: row.docsPath,
      }, deps);
      syncedMounts += 1;
    } catch (err) {
      lg.warn({ err, mountId: Number(row.id), repoUrl: normalizedUrl, branch }, 'repo-docs webhook sync failed');
    }
  }
  return { matchedMounts: rows.length, syncedMounts };
}
