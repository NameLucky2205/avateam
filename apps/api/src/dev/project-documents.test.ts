import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  assertProjectAccess: vi.fn(),
  canAccessProject: vi.fn(),
  rightsOfViewer: vi.fn(),
  recordVisibleTo: vi.fn(),
  assertMayChangeTask: vi.fn(),
  syncWikiLinks: vi.fn(),
}));
vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: (fn: (c: unknown) => unknown) => fn({ query: mocks.query }),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 7 }));
vi.mock('./boards.js', () => ({}));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess, canAccessProject: mocks.canAccessProject,
}));
vi.mock('../record-page/model.js', () => ({ sanitizePageHtml: (s: string) => s }));
vi.mock('../records.js', () => ({
  recordVisibleTo: mocks.recordVisibleTo,
  rightsOfViewer: mocks.rightsOfViewer,
  assertMayChangeTask: mocks.assertMayChangeTask,
}));
vi.mock('./wiki-access.js', () => ({
  assertWikiStaff: (v: Viewer) => { if (!v.isStaff) throw Object.assign(new Error('Только сотрудникам'), { status: 403 }); },
  assertWikiParentVisible: async () => null,
  assertNoFreshWikiSecret: vi.fn(),
  wikiPageFacts: async () => ({ restricted: false }),
}));
vi.mock('./wiki-links.js', () => ({
  syncWikiLinks: mocks.syncWikiLinks,
}));
vi.mock('./wiki-page-access.js', () => ({ USER_NAME: '' }));
vi.mock('../files/gc.js', () => ({}));
vi.mock('../helpdesk/knowledge-access.js', () => ({}));

import { canCreateProjectDocument, createProjectDocument, projectDocumentSchema } from './project-documents.js';

const viewer: Viewer = { userId: 18, role: 'member', isStaff: true };
const draft = { projectId: 11, taskId: 20, title: 'Порядок запуска', template: 'spec' as const };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.recordVisibleTo.mockResolvedValue(true);
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('INSERT INTO dev_wiki_pages')) return { rows: [{ id: 33, title: draft.title }] };
    if (sql.includes('INSERT INTO dev_wiki_links')) return { rowCount: 2 };
    throw new Error('Неожиданный запрос ' + sql);
  });
});

describe('Документы проекта (#346)', () => {
  it.each([true, false])('кнопка создания доступна только при праве редактировать проект (%s)', async (edit) => {
    mocks.canAccessProject.mockResolvedValue(true);
    mocks.rightsOfViewer.mockResolvedValue({ edit });
    expect(await canCreateProjectDocument(11, viewer)).toBe(edit);
    expect(mocks.rightsOfViewer).toHaveBeenCalledWith(11, viewer);
  });

  it('не раскрывает права на недоступный проект', async () => {
    mocks.canAccessProject.mockResolvedValue(false);
    expect(await canCreateProjectDocument(11, viewer)).toBe(false);
    expect(mocks.rightsOfViewer).not.toHaveBeenCalled();
  });

  it.each([['spec', 'Требования'], ['decision', 'Варианты'], ['retro', 'Что получилось']] as const)(
    'создаёт закрытую статью из шаблона %s и привязывает сразу к проекту и задаче',
    async (template, heading) => {
      const result = await createProjectDocument({ ...draft, template }, viewer);
      expect(result.id).toBe(33);
      expect(mocks.assertProjectAccess).toHaveBeenCalledWith(11, viewer);
      expect(mocks.recordVisibleTo).toHaveBeenCalledWith(20, viewer);
      expect(mocks.assertMayChangeTask.mock.calls).toEqual([[11, 18], [20, 18]]);
      const [page, links] = mocks.query.mock.calls;
      expect(page![0]).toContain('access_mode');
      expect(page![1]).toContain('restricted');
      expect(page![1][2]).toContain(heading);
      expect(page![1][2]).not.toMatch(/#20|Порядок запуска/);
      expect(links![0]).toContain('INSERT INTO dev_wiki_links');
      expect(links![0]).toContain('project_id');
      expect(links![1]).toEqual([7, 33, 11, 20]);
    },
  );

  it('без задачи привязывает статью только к проекту', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 33 }] }).mockResolvedValueOnce({ rowCount: 1 });
    await createProjectDocument({ ...draft, taskId: undefined }, viewer);
    expect(mocks.query.mock.calls[1]![1]).toEqual([7, 33, 11, null]);
    expect(mocks.assertMayChangeTask).toHaveBeenCalledTimes(1);
  });

  it('прерывает транзакцию при переносе задачи или подмене проекта', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 33 }] }).mockResolvedValueOnce({ rowCount: 1 });
    await expect(createProjectDocument(draft, viewer)).rejects.toMatchObject({ status: 404 });
  });

  it('не создаёт страницу для клиента, чужого проекта, скрытой задачи и наблюдателя', async () => {
    await expect(createProjectDocument(draft, { ...viewer, isStaff: false })).rejects.toMatchObject({ status: 403 });
    mocks.assertProjectAccess.mockRejectedValueOnce({ status: 404 });
    await expect(createProjectDocument(draft, viewer)).rejects.toMatchObject({ status: 404 });
    mocks.recordVisibleTo.mockResolvedValueOnce(false);
    await expect(createProjectDocument(draft, viewer)).rejects.toMatchObject({ status: 404 });
    mocks.assertMayChangeTask.mockRejectedValueOnce({ status: 403 });
    await expect(createProjectDocument(draft, viewer)).rejects.toMatchObject({ status: 403 });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('принимает только явное название, шаблон и положительные ссылки', () => {
    for (const patch of [{ title: '   ' }, { title: 'a'.repeat(201) }, { template: 'other' }, { projectId: 0 }, { taskId: -1 }]) {
      expect(projectDocumentSchema.safeParse({ ...draft, ...patch }).success).toBe(false);
    }
    expect(projectDocumentSchema.parse({ ...draft, title: '  Порядок запуска  ', html: 'чужой текст' })).toEqual(draft);
  });
});
