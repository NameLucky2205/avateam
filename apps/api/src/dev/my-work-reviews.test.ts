// Блок «Ждут моего ревью» для «Моей работы» (GitLab #388).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const poolQuery = vi.fn();
  const hiddenProjectRecordIds = vi.fn(async () => [] as number[]);
  const memberProjectIdsAmong = vi.fn(async (_u: number, ids: readonly number[]) => [...ids]);
  const projectKeysOfRecords = vi.fn(async () => new Map<number, string>());
  return { poolQuery, hiddenProjectRecordIds, memberProjectIdsAmong, projectKeysOfRecords };
});

vi.mock('../db.js', () => ({ pool: { query: mocks.poolQuery } }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('./project-access.js', () => ({
  hiddenProjectRecordIds: mocks.hiddenProjectRecordIds,
  memberProjectIdsAmong: mocks.memberProjectIdsAmong,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: Map<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));

const { matchesGitReviewer, readMyReviews, reducePendingReviews } = await import('./my-work-reviews.js');

const STAFF = { userId: 7, role: 'member' as const, isStaff: true };

describe('matchesGitReviewer, reducePendingReviews и readMyReviews (#388)', () => {
  beforeEach(() => {
    mocks.poolQuery.mockReset();
    mocks.hiddenProjectRecordIds.mockReset().mockResolvedValue([]);
    mocks.memberProjectIdsAmong.mockReset().mockImplementation(async (_u, ids) => [...ids]);
    mocks.projectKeysOfRecords.mockReset().mockResolvedValue(new Map());
  });

  it('сопоставляет ревьюера по e-mail, логину или полному имени «имя фамилия»', () => {
    const me = { login: 'a.kim', email: 'anna@example.com', name: 'Анна Ким' };
    expect(matchesGitReviewer([{ email: 'ANNA@example.com' }], me)).toBe(true);
    expect(matchesGitReviewer([{ username: 'A.KIM' }], me)).toBe(true);
    expect(matchesGitReviewer([{ name: '  анна   ким ' }], me)).toBe(true);
    expect(matchesGitReviewer([{ name: 'Анна' }], me)).toBe(false);
    expect(matchesGitReviewer([{ username: 'other', email: 'other@example.com', name: 'Иван Петров' }], me)).toBe(false);
    expect(matchesGitReviewer([{ name: 'Ан' }], { login: '', email: '', name: 'Ан' })).toBe(false);
  });

  it('reducePendingReviews не воскрешает влитый MR по запоздалому вебхуку, берёт автора из open и убирает одобренные', () => {
    const me = { login: 'a.kim', email: 'anna@example.com', name: 'Анна Ким' };
    const result = reducePendingReviews([
      // MR !100: открыт Виктором, потом назначен ревьюер другим пользователем → автор остаётся Виктор
      {
        id: 1, repoId: 10, iid: 100, title: 'Фича A', state: 'opened', action: 'open', draft: false,
        source: 'feat/a', target: 'main', updatedAt: '2026-12-14T08:00:00Z', receivedAt: '2026-12-14T08:00:01Z',
        eventUser: { username: 'viktor', name: 'Виктор Орлов' }, reviewers: [],
      },
      {
        id: 2, repoId: 10, iid: 100, title: 'Фича A', state: 'opened', action: 'update', draft: false,
        source: 'feat/a', target: 'main', updatedAt: '2026-12-14T09:00:00Z', receivedAt: '2026-12-14T09:00:01Z',
        eventUser: { username: 'lead', name: 'Тимлид' }, reviewers: [{ username: 'a.kim', name: 'Анна Ким' }],
      },
      // MR !101: влит, но потом с большим id пришёл запоздалый update — НЕ должен воскреснуть
      {
        id: 3, repoId: 10, iid: 101, title: 'Влитый MR', state: 'merged', action: 'merge', draft: false,
        source: 'fix/b', target: 'main', updatedAt: '2026-12-14T10:00:00Z', receivedAt: '2026-12-14T10:00:01Z',
        eventUser: { username: 'viktor', name: 'Виктор Орлов' }, reviewers: [{ username: 'a.kim' }],
      },
      {
        id: 99, repoId: 10, iid: 101, title: 'Влитый MR', state: 'opened', action: 'update', draft: false,
        source: 'fix/b', target: 'main', updatedAt: '2026-12-14T09:50:00Z', receivedAt: '2026-12-14T10:05:00Z',
        eventUser: { username: 'viktor', name: 'Виктор Орлов' }, reviewers: [{ username: 'a.kim' }],
      },
      // MR !102: одобрен этим ревьюером — уходит из очереди
      {
        id: 4, repoId: 10, iid: 102, title: 'Уже одобрен', state: 'opened', action: 'open', draft: false,
        source: 'feat/c', target: 'main', updatedAt: '2026-12-14T08:00:00Z', receivedAt: '2026-12-14T08:00:01Z',
        eventUser: { username: 'viktor', name: 'Виктор Орлов' }, reviewers: [{ username: 'a.kim' }],
      },
      {
        id: 5, repoId: 10, iid: 102, title: 'Уже одобрен', state: 'opened', action: 'approved', draft: false,
        source: 'feat/c', target: 'main', updatedAt: '2026-12-14T09:00:00Z', receivedAt: '2026-12-14T09:00:01Z',
        eventUser: { username: 'a.kim', name: 'Анна Ким' }, reviewers: [{ username: 'a.kim' }],
      },
      // MR !103: одобрен, а потом одобрение снято (unapproved) — снова ждёт ревью
      {
        id: 6, repoId: 10, iid: 103, title: 'Вернули на ревью', state: 'opened', action: 'approved', draft: false,
        source: 'feat/d', target: 'main', updatedAt: '2026-12-14T08:00:00Z', receivedAt: '2026-12-14T08:00:01Z',
        eventUser: { username: 'a.kim' }, reviewers: [{ username: 'a.kim' }],
      },
      {
        id: 7, repoId: 10, iid: 103, title: 'Вернули на ревью', state: 'opened', action: 'unapproved', draft: false,
        source: 'feat/d', target: 'main', updatedAt: '2026-12-14T08:30:00Z', receivedAt: '2026-12-14T08:30:01Z',
        eventUser: { username: 'a.kim' }, reviewers: [{ username: 'a.kim' }],
      },
    ], me);

    expect(result.map((r) => ({ iid: r.iid, author: r.author }))).toEqual([
      { iid: 100, author: 'Виктор Орлов' },
      { iid: 103, author: null },
    ]);
  });

  it('не отдаёт MR внешним клиентам', async () => {
    const res = await readMyReviews(1, { userId: 9, role: 'member', isStaff: false }, 10);
    expect(res).toEqual({ items: [], total: 0 });
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });

  it('склеивает name + surname, переиспользует hiddenIds и исключает репозитории закрытых/удалённых проектов', async () => {
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ login: 'other-login', email: '', name: 'Анна', surname: 'Ким' }] }) // users
      .mockResolvedValueOnce({
        rows: [
          { id: '10', title: 'Team ERP', provider: 'gitlab', base_url: 'https://git.example.com', project_path: 'avateam/avateam' },
          { id: '11', title: 'Secret Repo', provider: 'gitlab', base_url: 'https://git.example.com', project_path: 'secret/app' },
        ],
      }) // git_repos
      .mockResolvedValueOnce({
        rows: [
          { repo_id: '10', project_id: '100' },
          { repo_id: '11', project_id: '200' }, // скрытый или удалённый проект
        ],
      }) // project_repos (без deleted_at фильтра!)
      .mockResolvedValueOnce({ rows: [{ id: '100', title: 'Team ERP' }] }) // openProjects (200 отсутствует!)
      .mockResolvedValueOnce({
        rows: [
          {
            id: '50', repo_id: '10', received_at: '2026-12-14T10:00:00Z', iid: '287',
            title: 'Разработка: круговые блокировки', state: 'opened', action: 'open', draft: false,
            source: 'feat/407', target: 'main', updated_at: '2026-12-14T10:05:00Z',
            user_username: 'viktor', user_email: null, user_name: 'Виктор',
            reviewers: [{ name: 'Анна Ким' }],
          },
        ],
      }) // git_events
      .mockResolvedValueOnce({ rows: [{ repo_id: '10', ref: '287', record_id: '62501' }] }) // git_links
      .mockResolvedValueOnce({ rows: [{ id: '62501', title: 'Круговые блокировки' }] }); // visible tasks

    const res = await readMyReviews(1, STAFF, 10, [200]);
    // Не перечитывал hiddenProjectRecordIds, раз hiddenIds передали сверху
    expect(mocks.hiddenProjectRecordIds).not.toHaveBeenCalled();
    // В git_events передан только видимый репозиторий 10 (11 из скрытого/удалённого проекта отсечён)
    expect(mocks.poolQuery.mock.calls[4]![1][1]).toEqual([10]);
    expect(res.total).toBe(1);
    expect(res.items).toEqual([{
      repoId: 10,
      repoName: 'Team ERP',
      iid: 287,
      title: 'Разработка: круговые блокировки',
      url: 'https://git.example.com/avateam/avateam/-/merge_requests/287',
      author: 'Виктор',
      sourceBranch: 'feat/407',
      targetBranch: 'main',
      updatedAt: '2026-12-14T10:05:00.000Z',
      projectId: 100,
      projectName: 'Team ERP',
      recordId: 62501,
      recordKey: 'AVA-62501',
      recordTitle: 'Круговые блокировки',
    }]);
  });
});
