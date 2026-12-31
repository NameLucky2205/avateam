// Тесты живой страницы релиза и списка релизов в вики проекта (GitLab #398).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const {
  poolQueryMock,
  txMock,
  accountIdMock,
  assertMayChangeTaskMock,
  rightsOfViewerMock,
  visibleProjectTitlesMock,
  visibleProjectsAmongMock,
  projectsOfProductMock,
  readReleaseListMock,
  readReleaseCardMock,
  readReleaseTasksMock,
  assertNoFreshWikiSecretMock,
  assertWikiReadableMock,
  wikiFactsForViewerMock,
  syncWikiLinksMock,
} = vi.hoisted(() => ({
  poolQueryMock: vi.fn(),
  txMock: vi.fn(),
  accountIdMock: vi.fn(async () => 1),
  assertMayChangeTaskMock: vi.fn(async () => {}),
  rightsOfViewerMock: vi.fn(async () => ({ edit: true })),
  visibleProjectTitlesMock: vi.fn(async () => new Map<number, string>([[10, 'AvaTeam']])),
  visibleProjectsAmongMock: vi.fn(async () => new Set<number>([10])),
  projectsOfProductMock: vi.fn(async () => [10]),
  readReleaseListMock: vi.fn(),
  readReleaseCardMock: vi.fn(),
  readReleaseTasksMock: vi.fn(),
  assertNoFreshWikiSecretMock: vi.fn(async () => {}),
  assertWikiReadableMock: vi.fn(async () => ({})),
  wikiFactsForViewerMock: vi.fn(async () => ({ createdBy: 7, restricted: false, denied: false, editGrant: true, space: 'wiki' })),
  syncWikiLinksMock: vi.fn(async () => {}),
}));

vi.mock('../db.js', () => ({
  pool: { query: poolQueryMock },
  tx: txMock,
}));
vi.mock('../metamodel.js', () => ({
  accountId: accountIdMock,
}));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: async <T>(_userId: number, fn: () => Promise<T>): Promise<T> => fn(),
}));
vi.mock('../permissions.js', () => ({
  visibleDataSql: (_role: string, _ot: string, _key: string, expr: string) => expr,
}));
vi.mock('../records.js', () => ({
  assertMayChangeTask: assertMayChangeTaskMock,
  rightsOfViewer: rightsOfViewerMock,
  recordReadScopeSql: () => '',
}));
vi.mock('./project-access.js', () => ({
  readScopeForRecords: async () => ({}),
}));
vi.mock('./products.js', () => ({
  projectsOfProduct: projectsOfProductMock,
}));
vi.mock('./release-list.js', () => ({
  readReleaseList: readReleaseListMock,
}));
vi.mock('./release-passport.js', () => ({
  readReleaseCard: readReleaseCardMock,
}));
vi.mock('./release-tasks.js', () => ({
  readReleaseTasks: readReleaseTasksMock,
}));
vi.mock('./visible-projects.js', () => ({
  visibleProjectTitles: visibleProjectTitlesMock,
  visibleProjectsAmong: visibleProjectsAmongMock,
}));
vi.mock('./wiki-access.js', () => ({
  assertWikiStaff: (viewer: Viewer) => {
    if (viewer.isStaff === false) throw Object.assign(new Error('Доступно сотрудникам'), { status: 403 });
  },
  wikiVisibleSql: () => 'TRUE',
  assertNoFreshWikiSecret: assertNoFreshWikiSecretMock,
  assertWikiReadable: assertWikiReadableMock,
  wikiFactsForViewer: wikiFactsForViewerMock,
}));
vi.mock('./wiki-links.js', () => ({
  syncWikiLinks: syncWikiLinksMock,
}));

import { ensureWikiReleasePage, listProjectWikiReleases, readWikiReleasePage } from './wiki-release.js';

const STAFF: Viewer = { userId: 7, role: 'member', isStaff: true };
const EXTERNAL: Viewer = { userId: 8, role: 'member', isStaff: false };

const SAMPLE_CARD = {
  id: 3,
  boardId: 101,
  productId: 10,
  productName: 'AvaTeam',
  name: 'Весенний релиз',
  version: '2.4.0',
  state: 'active' as const,
  endsOn: '2026-05-01',
  closed: 3,
  total: 5,
  percent: 60,
  canRun: true,
  why: 'Выкатить новый раздел «Разработка»',
  audience: 'Команды разработки',
  success: 'Все вехи закрыты в срок',
  owner: { id: 15, name: 'Иван Петров', active: true },
  forecast: { p50: '2026-04-28', p85: '2026-05-03' },
};

describe('wiki-release service (GitLab #398)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assertMayChangeTaskMock.mockResolvedValue(undefined);
    rightsOfViewerMock.mockResolvedValue({ edit: true });
    visibleProjectTitlesMock.mockResolvedValue(new Map([[10, 'AvaTeam']]));
    visibleProjectsAmongMock.mockResolvedValue(new Set([10]));
    projectsOfProductMock.mockResolvedValue([10]);
  });

  it('блокирует внешних контактов (isStaff === false)', async () => {
    await expect(listProjectWikiReleases(10, EXTERNAL)).rejects.toMatchObject({ status: 403 });
    await expect(readWikiReleasePage(101, EXTERNAL)).rejects.toMatchObject({ status: 403 });
    await expect(ensureWikiReleasePage(101, EXTERNAL)).rejects.toMatchObject({ status: 403 });
  });

  it('возвращает список релизов проекта с привязанными страницами вики', async () => {
    readReleaseListMock.mockResolvedValueOnce({ items: [SAMPLE_CARD] });
    poolQueryMock.mockResolvedValueOnce({ rows: [{ id: '55', release_board_id: '101' }] });

    const res = await listProjectWikiReleases(10, STAFF);
    expect(res.projectName).toBe('AvaTeam');
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ boardId: 101, version: '2.4.0', pageId: 55 });
  });

  it('собирает живую страницу релиза из readReleaseCard (паспорт why, KPI, эпики, тест-стенд)', async () => {
    readReleaseCardMock.mockResolvedValueOnce(SAMPLE_CARD);
    readReleaseTasksMock.mockResolvedValueOnce({
      tasks: [
        { id: 1, closed: true, foundIn: null, projectName: 'AvaTeam' },
        { id: 2, closed: false, foundIn: '2.4.0', projectName: 'AvaTeam' },
      ],
    });

    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ id: '1', parent_id: '500', est: '3' }, { id: '2', parent_id: '500', est: '5' }] })
      .mockResolvedValueOnce({ rows: [{ id: '500', title: 'Перестройка Разработки' }] })
      .mockResolvedValueOnce({ rows: [{ updated_at: new Date('2026-04-20T10:00:00Z') }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [{
          id: '90',
          environment: 'staging',
          tier: 'staging',
          ref: 'refs/tags/v2.4.0-rc1',
          sha: 'abcdef123456',
          at: new Date('2026-04-21T12:00:00Z'),
        }],
      });

    const page = await readWikiReleasePage(101, STAFF);
    expect(page).not.toBeNull();
    expect(page!.title).toBe('2.4.0 · Весенний релиз');
    expect(page!.goal).toContain('Выкатить новый раздел «Разработка»');
    expect(page!.kpi.pointsDone).toBe(3);
    expect(page!.kpi.pointsTotal).toBe(8);
    expect(page!.kpi.testVersion).toBe('2.4.0-rc1');
    expect(page!.groups).toEqual([
      { epicId: 500, title: 'Перестройка Разработки', subtitle: 'эпик релиза', closed: 1, total: 2, percent: 50 },
    ]);
    expect(page!.incidents).toContain('Найдено багов в релизе: 1');
    expect(page!.related.map((r) => r.kind)).toEqual(['release', 'version']);
  });

  it('#529: находит последнюю тестовую выкладку в SQL до LIMIT 1 даже после 40+ продовых/preview выкладок и без дублирования через JOIN project_repos', async () => {
    readReleaseCardMock.mockResolvedValueOnce(SAMPLE_CARD);
    readReleaseTasksMock.mockResolvedValueOnce({ tasks: [] });
    projectsOfProductMock.mockResolvedValueOnce([10, 11, 12]);
    visibleProjectsAmongMock.mockResolvedValueOnce(new Set([10, 11, 12]));

    // 45 свежих нетестовых выкладок поверх одной тестовой выкладки в истории.
    const allDeploys = [
      ...Array.from({ length: 45 }, (_, i) => ({
        id: String(200 - i),
        environment: i % 2 === 0 ? 'production' : `preview-${i}`,
        tier: i % 2 === 0 ? 'production' : 'other',
        ref: `refs/tags/v2.4.${45 - i}`,
        sha: `prod${String(i).padStart(36, '0')}`,
        at: new Date(Date.UTC(2026, 4, 1, 12, 45 - i)),
      })),
      {
        id: '100',
        environment: 'staging',
        tier: 'staging',
        ref: 'refs/tags/v2.4.0-rc2',
        sha: 'abcdef1234567890abcdef1234567890abcdef12',
        at: new Date('2026-04-21T12:00:00Z'),
      },
    ];

    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ updated_at: new Date('2026-04-20T10:00:00Z') }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockImplementationOnce(async (sql: string, params: unknown[]) => {
        expect(sql).toContain('FROM git_deployments d');
        expect(sql).toContain('EXISTS (');
        expect(sql).not.toContain('JOIN project_repos');
        expect(sql).toContain("lower(COALESCE(d.tier, '')) IN ('staging', 'testing')");
        expect(sql).toContain("lower(COALESCE(d.environment, '')) IN ('test', 'testing', 'staging', 'stage')");
        expect(sql).toContain('LIMIT 1');
        expect(sql).not.toContain('LIMIT 40');
        expect(params).toEqual([1, [10, 11, 12]]);

        // Имитация SQL-фильтрации по isTestDeploySql + LIMIT 1 поверх 45+ нетестовых записей.
        const filtered = allDeploys.filter((d) => {
          const t = d.tier.toLowerCase();
          const e = d.environment.toLowerCase();
          return !(t === 'production' || e === 'production' || e === 'prod')
            && (['staging', 'testing'].includes(t) || ['test', 'testing', 'staging', 'stage'].includes(e));
        });
        return { rows: filtered.slice(0, 1) };
      });

    const page = await readWikiReleasePage(101, STAFF);
    expect(page).not.toBeNull();
    expect(page!.kpi.testVersion).toBe('2.4.0-rc2');
    expect(page!.kpi.testVersionKey).toBe('deploy:100');
    expect(page!.kpi.testVersionAt).toBe('2026-04-21T12:00:00.000Z');
  });

  it('ensureWikiReleasePage для приватного продукта создаёт restricted-страницу с dev_wiki_access и проверкой секретов', async () => {
    readReleaseCardMock.mockResolvedValue(SAMPLE_CARD);
    readReleaseTasksMock.mockResolvedValueOnce({ tasks: [] });
    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ updated_at: new Date('2026-04-20T10:00:00Z') }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const clientQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [] }) // existing active check
      .mockResolvedValueOnce({ rows: [{ mode: 'selected', owner_id: '20' }] }) // project_access
      .mockResolvedValueOnce({ rows: [{ user_id: '21' }, { user_id: '7' }] }) // project_access_users
      .mockResolvedValueOnce({ rows: [{ id: '321' }] }) // INSERT dev_wiki_pages
      .mockResolvedValueOnce({ rows: [] }); // INSERT dev_wiki_access

    txMock.mockImplementationOnce(async (fn: (c: { query: typeof clientQuery }) => Promise<unknown>) =>
      fn({ query: clientQuery }),
    );

    const ensured = await ensureWikiReleasePage(101, STAFF);
    expect(ensured).toEqual({ pageId: 321, created: true });
    expect(assertNoFreshWikiSecretMock).toHaveBeenCalledTimes(1);
    const insertCall = clientQuery.mock.calls[4];
    expect(insertCall?.[0]).toContain('access_mode');
    expect(insertCall?.[1]?.[3]).toBe('restricted');
    const grantCall = clientQuery.mock.calls[5];
    expect(grantCall?.[0]).toContain('INSERT INTO dev_wiki_access');
    expect(grantCall?.[0]).toContain("usr.status = 'active'");
    // Пользователь 15 (card.owner) не входит в project_access_users приватного продукта — не должен получать доступ.
    expect(grantCall?.[1]?.[3]).toEqual([20, 21]);
    expect(grantCall?.[1]?.[3]).not.toContain(15);
    expect(syncWikiLinksMock).toHaveBeenCalledWith(expect.anything(), 1, 321, expect.any(Array), { isNew: true });
  });

  it('ensureWikiReleasePage не раскрывает ID скрытой (admin_only/restricted) страницы и не пускает наблюдателя', async () => {
    readReleaseCardMock.mockResolvedValue({ ...SAMPLE_CARD, canRun: false });
    readReleaseTasksMock.mockResolvedValueOnce({ tasks: [] });
    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ updated_at: new Date() }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    assertMayChangeTaskMock.mockRejectedValueOnce(Object.assign(new Error('Только чтение'), { status: 403 }));
    await expect(ensureWikiReleasePage(101, STAFF)).rejects.toMatchObject({ status: 403 });

    readReleaseCardMock.mockResolvedValue(SAMPLE_CARD);
    readReleaseTasksMock.mockResolvedValueOnce({ tasks: [] });
    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ updated_at: new Date() }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const clientQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: '777' }] });
    txMock.mockImplementationOnce(async (fn: (c: { query: typeof clientQuery }) => Promise<unknown>) =>
      fn({ query: clientQuery }),
    );
    assertWikiReadableMock.mockRejectedValueOnce(Object.assign(new Error('Страница не найдена'), { status: 404 }));
    await expect(ensureWikiReleasePage(101, STAFF)).rejects.toMatchObject({ status: 404 });
  });
});
