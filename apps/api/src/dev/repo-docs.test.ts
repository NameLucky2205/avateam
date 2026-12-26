import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  assertProjectAccess: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));
vi.mock('../metamodel.js', () => ({
  accountId: mocks.accountId,
  accountTimezone: vi.fn().mockResolvedValue('Europe/Moscow'),
}));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
}));

import {
  assertRepoDocNotEditable,
  buildGitLabBlobUrl,
  buildRepoDocsTree,
  createRepoDocMount,
  extractMarkdownTitle,
  getRepoDocFile,
  isTrustedRepoDocsGitLabBaseUrl,
  normalizeBranch,
  normalizeDocsPath,
  parseGitLabRepoUrl,
  syncRepoDocMount,
  syncRepoDocsOnGitEvent,
} from './repo-docs.js';

const adminViewer: Viewer = { userId: 1, role: 'admin', isStaff: true };
const memberViewer: Viewer = { userId: 5, role: 'member', isStaff: true };
const externalViewer: Viewer = { userId: 9, role: 'member', isStaff: false };

describe('dev/repo-docs (#435)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.assertProjectAccess.mockResolvedValue(undefined);
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => unknown) =>
      fn({ query: mocks.txQuery }),
    );
  });

  describe('валидация URL, ветки, пути, заголовков и дерева', () => {
    it('нормализует URL репозитория и строит blob_url', () => {
      const parsed = parseGitLabRepoUrl('https://git.example.com/avateam/avateam.git/');
      expect(parsed).toEqual({
        baseUrl: 'https://git.example.com',
        projectPath: 'avateam/avateam',
        normalizedUrl: 'https://git.example.com/avateam/avateam',
      });
      expect(buildGitLabBlobUrl(parsed.baseUrl, parsed.projectPath, 'main', 'docs/api/auth.md'))
        .toBe('https://git.example.com/avateam/avateam/-/blob/main/docs/api/auth.md');
    });

    it('отклоняет path traversal и некорректные URL/ветки', () => {
      expect(() => parseGitLabRepoUrl('https://user:pass@git.example.com/a/b')).toThrow();
      expect(() => parseGitLabRepoUrl('file:///etc/passwd')).toThrow();
      expect(() => normalizeDocsPath('../secrets')).toThrow();
      expect(() => normalizeDocsPath('docs/../../etc')).toThrow();
      expect(() => normalizeBranch('main..evil')).toThrow();
      expect(() => normalizeBranch('main branch')).toThrow();
      expect(normalizeDocsPath('/docs/guides/')).toBe('docs/guides');
      expect(normalizeBranch('')).toBe('main');
    });

    it('извлекает H1 вне fenced code block, иначе берёт имя файла', () => {
      const md = '```bash\n# не заголовок\n```\n\n# Архитектура TeamERP\nТекст';
      expect(extractMarkdownTitle(md, 'docs/arch.md')).toBe('Архитектура TeamERP');
      expect(extractMarkdownTitle('Просто текст без заголовка', 'docs/runbook.md')).toBe('runbook');
    });

    it('строит иерархическое дерево папок и файлов (папки первыми)', () => {
      const tree = buildRepoDocsTree([
        { id: 1, mountId: 10, filePath: 'docs/README.md', title: 'Обзор', blobUrl: 'u1', commitSha: null, updatedAt: '' },
        { id: 2, mountId: 10, filePath: 'docs/api/auth.md', title: 'Авторизация', blobUrl: 'u2', commitSha: null, updatedAt: '' },
        { id: 3, mountId: 10, filePath: 'docs/api/users.md', title: 'Пользователи', blobUrl: 'u3', commitSha: null, updatedAt: '' },
      ], 'docs');

      expect(tree).toHaveLength(2);
      expect(tree[0]).toMatchObject({ kind: 'dir', name: 'api', path: 'api' });
      expect(tree[0]!.children).toHaveLength(2);
      expect(tree[1]).toMatchObject({ kind: 'file', name: 'README.md', fileId: 1, title: 'Обзор' });
    });

    it('isTrustedRepoDocsGitLabBaseUrl сверяет origin с GITLAB_URL', () => {
      expect(isTrustedRepoDocsGitLabBaseUrl('https://git.example.com', 'https://git.example.com')).toBe(true);
      expect(isTrustedRepoDocsGitLabBaseUrl('https://evil.example.com', 'https://git.example.com')).toBe(false);
    });

    it('assertRepoDocNotEditable отклоняет правку зеркала документации с кодом repo_doc_readonly', () => {
      expect(() => assertRepoDocNotEditable()).toThrowError(/только для чтения/);
      try {
        assertRepoDocNotEditable();
      } catch (e) {
        expect(e).toMatchObject({ status: 403, code: 'repo_doc_readonly' });
      }
    });
  });

  it('createRepoDocMount и syncRepoDocMount синхронизируют Markdown-файлы, удаляют устаревшие и проверяют права', async () => {
    // Рядовой участник (не владелец проекта) получает 403
    mocks.query.mockResolvedValueOnce({ rows: [{ ownerId: '1', authorId: '1' }] });
    await expect(createRepoDocMount({
      projectId: 62459,
      repoUrl: 'https://git.example.com/avateam/avateam',
    }, memberViewer)).rejects.toMatchObject({ status: 403 });

    // Внешний пользователь получает 403
    await expect(getRepoDocFile(1, externalViewer)).rejects.toMatchObject({ status: 403 });

    // Админ запускает syncRepoDocMount
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: '10',
        projectId: '62459',
        repoUrl: 'https://git.example.com/avateam/avateam',
        branch: 'main',
        docsPath: 'docs',
      }],
    });
    mocks.txQuery
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // UPSERT docs/README.md
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // DELETE stale files (1 removed)
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // UPDATE mount sha

    const fetchTree = vi.fn().mockResolvedValue([
      { type: 'tree', name: 'api', path: 'docs/api' },
      { type: 'blob', name: 'README.md', path: 'docs/README.md' },
      { type: 'blob', name: 'diagram.png', path: 'docs/diagram.png' }, // пропускаем не-md
    ]);
    const fetchFile = vi.fn().mockResolvedValue({
      file_path: 'docs/README.md',
      encoding: 'base64',
      content: Buffer.from('# Главная документация\nОписание проекта', 'utf8').toString('base64'),
      last_commit_id: 'abcdef1234567890',
    });

    const result = await syncRepoDocMount(10, adminViewer, {
      getToken: () => 'test-token',
      isTrustedOrigin: () => true,
      fetchTree,
      fetchFile,
    });

    expect(result.syncedCount).toBe(1);
    expect(result.removedCount).toBe(1);
    expect(result.lastSyncedSha).toBe('abcdef1234567890');
    expect(fetchFile).toHaveBeenCalledTimes(1);
    // Проверяем переданные в INSERT title и blob_url
    const insertParams = mocks.txQuery.mock.calls[0]![1]!;
    expect(insertParams[3]).toBe('Главная документация');
    expect(insertParams[5]).toBe('https://git.example.com/avateam/avateam/-/blob/main/docs/README.md');
  });

  it('syncRepoDocMount блокирует отправку токена на недоверенный origin (409)', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: '10',
        projectId: '62459',
        repoUrl: 'https://attacker.example/foo/bar',
        branch: 'main',
        docsPath: 'docs',
      }],
    });
    const fetchTree = vi.fn();

    await expect(syncRepoDocMount(10, adminViewer, {
      getToken: () => 'secret-token',
      isTrustedOrigin: () => false,
      fetchTree,
    })).rejects.toMatchObject({ status: 409 });
    expect(fetchTree).not.toHaveBeenCalled();
  });

  it('getRepoDocFile проверяет доступ к проекту (404 для чужого закрытого проекта) и отдаёт readOnly: true', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: '5',
        mountId: '10',
        projectId: '62459',
        filePath: 'docs/arch.md',
        title: 'Архитектура',
        contentMd: '# Архитектура',
        blobUrl: 'https://git.example.com/avateam/avateam/-/blob/main/docs/arch.md',
        commitSha: '1234567',
        updatedAt: '2026-12-15T10:00:00.000Z',
        repoUrl: 'https://git.example.com/avateam/avateam',
        branch: 'main',
        docsPath: 'docs',
      }],
    });
    mocks.assertProjectAccess.mockRejectedValueOnce(Object.assign(new Error('Нет доступа'), { status: 403 }));

    await expect(getRepoDocFile(5, memberViewer)).rejects.toMatchObject({ status: 404 });

    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: '5',
        mountId: '10',
        projectId: '62459',
        filePath: 'docs/arch.md',
        title: 'Архитектура',
        contentMd: '# Архитектура',
        blobUrl: 'https://git.example.com/avateam/avateam/-/blob/main/docs/arch.md',
        commitSha: '1234567',
        updatedAt: '2026-12-15T10:00:00.000Z',
        repoUrl: 'https://git.example.com/avateam/avateam',
        branch: 'main',
        docsPath: 'docs',
      }],
    });
    const file = await getRepoDocFile(5, memberViewer);
    expect(file.readOnly).toBe(true);
    expect(file.blobUrl).toContain('/-/blob/main/docs/arch.md');
  });

  it('syncRepoDocsOnGitEvent синхронизирует подходящие подключения по push/merge ветки', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: '10',
        repoUrl: 'https://git.example.com/avateam/avateam',
        branch: 'main',
        docsPath: 'docs',
      }],
    });
    mocks.txQuery
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // DELETE when empty
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // UPDATE mount

    const res = await syncRepoDocsOnGitEvent(
      { repoUrl: 'https://git.example.com/avateam/avateam.git', branch: 'main', commitSha: 'deadbeef' },
      {
        getToken: () => 'tok',
        isTrustedOrigin: () => true,
        fetchTree: vi.fn().mockResolvedValue([]),
        fetchFile: vi.fn(),
      },
    );
    expect(res).toEqual({ matchedMounts: 1, syncedMounts: 1 });
  });
});
