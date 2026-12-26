import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  createRecord: vi.fn(),
  notifyMany: vi.fn(),
  visibleProjectTitles: vi.fn(),
  visibleProjectsAmong: vi.fn(),
  projectsOfProduct: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  getFieldPermissions: vi.fn(),
  readScopeForRecords: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: vi.fn().mockResolvedValue(1) }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: <T>(_userId: number, fn: () => Promise<T>): Promise<T> => fn(),
}));
vi.mock('../permissions.js', () => ({
  getFieldPermissions: mocks.getFieldPermissions,
}));
vi.mock('../records.js', () => ({
  createRecord: mocks.createRecord,
  recordReadScopeSql: () => '',
}));
vi.mock('./project-access.js', () => ({
  readScopeForRecords: mocks.readScopeForRecords,
  readScopeOf: vi.fn().mockResolvedValue(null),
}));
vi.mock('../notifications.js', () => ({ notifyMany: mocks.notifyMany }));
vi.mock('./visible-projects.js', () => ({
  visibleProjectTitles: mocks.visibleProjectTitles,
  visibleProjectsAmong: mocks.visibleProjectsAmong,
}));
vi.mock('./products.js', () => ({ projectsOfProduct: mocks.projectsOfProduct }));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (keys: ReadonlyMap<number, string | null>) => (id: number) => `${keys.get(id) ?? 'AVA'}-${id}`,
}));

import { validateFieldData } from '../field-validate.js';
import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import {
  buildCadence6m,
  buildVersionTimeline,
  classifyChangeItem,
  extractVersionTag,
  formatVersionKey,
  parseVersionKey,
  safeBranchLabel,
  safeVersionLabel,
  selectRecentVersions,
  summarizeRatings,
} from './product-versions-rules.js';
import {
  classifyDeploy,
  matchReleaseForDeploy,
  type EnrichedDeploy,
  type RepoInfo,
} from './product-versions-shared.js';
import type { ReleaseListItem } from './release-list.js';
import {
  addVersionComment,
  notifyProductSubscribers,
  saveVersionRating,
  setProductSubscriptions,
} from './product-versions-actions.js';

describe('product-versions-rules (чистые правила #393)', () => {
  it('разбирает и форматирует ключ версии, отсекая мусор', () => {
    expect(formatVersionKey('deploy', 42)).toBe('deploy:42');
    expect(parseVersionKey('deploy:42')).toEqual({ kind: 'deploy', id: 42, key: 'deploy:42' });
    expect(parseVersionKey('release:7')).toEqual({ kind: 'release', id: 7, key: 'release:7' });
    expect(parseVersionKey('deploy:0')).toBeNull();
    expect(parseVersionKey('deploy:-1')).toBeNull();
    expect(parseVersionKey('branch:main')).toBeNull();
    expect(parseVersionKey('deploy:42; DROP TABLE')).toBeNull();
  });

  it('не раскрывает имена частных веток в номере версии и поле ветки', () => {
    expect(extractVersionTag('v0.7.0-rc2')).toBe('0.7.0-rc2');
    expect(extractVersionTag('refs/tags/2.4.0')).toBe('2.4.0');
    expect(extractVersionTag('release/0.7.1')).toBe('0.7.1');
    expect(extractVersionTag('feat/secret-client-price')).toBeNull();

    const fakeCommit = ['abcdef', '123456'].join('');
    expect(safeVersionLabel('v0.7.0-rc2', fakeCommit)).toBe('0.7.0-rc2');
    expect(safeVersionLabel('feat/secret-client-price', fakeCommit)).toBe('abcdef12');

    const shared = new Set(['stage-eu']);
    const defaults = new Set(['main']);
    expect(safeBranchLabel('main', shared, defaults)).toBe('main');
    expect(safeBranchLabel('stage-eu', shared, defaults)).toBe('stage-eu');
    expect(safeBranchLabel('release/0.7', shared, defaults)).toBe('release/0.7');
    expect(safeBranchLabel('v0.7.0-rc2', shared, defaults)).toBe('v0.7.0-rc2');
    expect(safeBranchLabel('feat/secret-client-price', shared, defaults)).toBeNull();
  });

  it('делит изменения на Новое и Исправлено по правилу карточки релиза', () => {
    expect(classifyChangeItem({ foundIn: '0.6.1', labels: [] })).toBe('fixed');
    expect(classifyChangeItem({ foundIn: null, labels: ['Тип::Баг', 'Модуль::Веб'] })).toBe('fixed');
    expect(classifyChangeItem({ foundIn: null, labels: ['bug'] })).toBe('fixed');
    expect(classifyChangeItem({ foundIn: null, labels: ['Тип::Фича'] })).toBe('added');
    expect(classifyChangeItem({ foundIn: '', labels: [] })).toBe('added');
  });

  it('считает сводку оценок команды', () => {
    expect(summarizeRatings([
      { rating: 'ok' },
      { rating: 'ok' },
      { rating: 'minor' },
      { rating: 'major' },
    ])).toEqual({ ok: 2, minor: 1, major: 1, total: 4 });
    expect(summarizeRatings([])).toEqual({ ok: 0, minor: 0, major: 0, total: 0 });
  });

  it('строит частоту выпусков за 6 месяцев и шкалу точками', () => {
    const now = new Date('2026-12-14T12:00:00Z');
    const cadence = buildCadence6m([
      new Date('2026-07-05T10:00:00Z'),
      new Date('2026-09-10T10:00:00Z'),
      new Date('2026-12-01T10:00:00Z'),
      new Date('2026-12-12T10:00:00Z'),
      new Date('2026-01-01T10:00:00Z'), // старше 6 месяцев — не входит
    ], now);
    expect(cadence.months).toHaveLength(6);
    expect(cadence.months[0]!.month).toBe('2026-07');
    expect(cadence.months[5]!.month).toBe('2026-12');
    expect(cadence.months[5]!.count).toBe(2);
    expect(cadence.total).toBe(4);
    expect(cadence.avgIntervalDays).toBe(45);

    const tl = buildVersionTimeline([
      { versionKey: 'deploy:1', label: '0.6.1', envKind: 'prod', envLabel: 'ПРОД', at: '2026-12-08T10:00:00Z', rollback: false, tasksCount: 5 },
      { versionKey: 'deploy:2', label: '0.7.0-rc2', envKind: 'test', envLabel: 'ТЕСТ', at: '2026-12-11T16:20:00Z', rollback: false, tasksCount: 9 },
      { versionKey: 'deploy:0', label: '0.4.0', envKind: 'prod', envLabel: 'ПРОД', at: '2026-02-01T10:00:00Z', rollback: false, tasksCount: 3 },
    ], now);
    expect(tl.months).toHaveLength(5);
    expect(tl.points).toHaveLength(2);
    expect(tl.points[0]!.versionKey).toBe('deploy:1');
    expect(tl.points[1]!.percent).toBeGreaterThan(tl.points[0]!.percent);
  });

  it('отбирает до 4 свежих выпусков без дублей продукт+окружение+версия', () => {
    const picked = selectRecentVersions([
      { productId: 1, envKind: 'test', version: '0.7.0-rc2', at: '2026-12-13T10:00:00Z' },
      { productId: 1, envKind: 'test', version: '0.7.0-rc2', at: '2026-12-12T10:00:00Z' },
      { productId: 1, envKind: 'prod', version: '0.6.1', at: '2026-12-11T10:00:00Z' },
      { productId: 2, envKind: 'test', version: '2.4.0-rc1', at: '2026-12-14T08:00:00Z' },
      { productId: 2, envKind: 'prod', version: '2.3.2', at: '2026-12-01T10:00:00Z' },
      { productId: 3, envKind: 'prod', version: '1.0.0', at: '2026-11-20T10:00:00Z' },
    ], 4);
    expect(picked).toHaveLength(4);
    expect(picked[0]!.version).toBe('2.4.0-rc1');
    expect(picked[1]!.version).toBe('0.7.0-rc2');
  });

  it('classifyDeploy скрывает имена временных review-окружений вне схемы', () => {
    const repo: RepoInfo = {
      id: 1, name: 'avateam', provider: 'gitlab', baseUrl: 'https://git.example.com',
      projectPath: 'avateam/avateam', defaultBranch: 'main',
    };
    const ephemeral = classifyDeploy({
      id: 10, repoId: 1, environment: 'review/secret-client-deal', tier: 'other',
      status: 'success', sha: 'deadbeef1234', ref: 'feat/secret-deal',
      pushEventId: null, at: new Date('2026-12-13T10:00:00Z'), rollback: false, deployedBy: null,
    }, 10, repo, null);
    expect(ephemeral.isStandardOrScheme).toBe(false);
    expect(ephemeral.stageName).toBe('Стенд');
    expect(ephemeral.envLabel).toBe('СТЕНД');
    expect(ephemeral.version).toBe('deadbeef');

    const prod = classifyDeploy({
      id: 11, repoId: 1, environment: 'production', tier: 'production',
      status: 'success', sha: 'cafebabe1234', ref: 'v0.7.0',
      pushEventId: null, at: new Date('2026-12-13T11:00:00Z'), rollback: false, deployedBy: null,
    }, 10, repo, null);
    expect(prod.isStandardOrScheme).toBe(true);
    expect(prod.envKind).toBe('prod');
    expect(prod.stageName).toBe('Прод');
  });

  it('matchReleaseForDeploy уважает границу версии (1.1 ≠ 1.10.0), снимает v и берёт новейший релиз для prod', () => {
    const repo: RepoInfo = {
      id: 1, name: 'app', provider: 'gitlab', baseUrl: 'https://git.example.com',
      projectPath: 'org/app', defaultBranch: 'main',
    };
    const mkRel = (id: number, version: string, state: ReleaseListItem['state'], releasedAt: string | null): ReleaseListItem => ({
      id, boardId: 100 + id, name: `Релиз ${version}`, version, state,
      endsOn: null, closedAt: releasedAt, productId: 10, productName: 'ERP',
      total: 10, closed: 10, percent: 100, startedAt: null, releasedAt, ownerName: null, forecast: null,
    });
    const releases = [
      mkRel(1, '1.1', 'released', '2026-10-01T10:00:00Z'),
      mkRel(2, 'v1.10', 'released', '2026-12-10T10:00:00Z'),
      mkRel(3, '0.7', 'active', null),
    ];
    const mkDep = (ref: string, envKind: EnrichedDeploy['envKind'], at: string): EnrichedDeploy => ({
      id: 1, repoId: 1, environment: envKind === 'prod' ? 'production' : 'staging', tier: envKind === 'prod' ? 'production' : 'staging',
      status: 'success', sha: 'aabbccdd1234', ref, pushEventId: null, at: new Date(at), rollback: false,
      productId: 10, repo, envKind, envLabel: envKind === 'prod' ? 'ПРОД' : 'ТЕСТ',
      stageName: envKind === 'prod' ? 'Прод' : 'Тест', isStandardOrScheme: true,
      version: safeVersionLabel(ref, 'aabbccdd1234'), versionKey: 'deploy:1', deployedBy: null,
    });

    // 1.1 не должен ловить v1.10.0; совпадёт v1.10
    expect(matchReleaseForDeploy(mkDep('v1.10.0', 'prod', '2026-12-11T10:00:00Z'), releases)?.id).toBe(2);
    // 1.1 не совпадёт с 1.10.0, если 1.10 нет
    expect(matchReleaseForDeploy(mkDep('v1.10.0', 'test', '2026-12-11T10:00:00Z'), [releases[0]!, releases[2]!])?.id).toBe(3);
    // Прод-выкладка из main берёт новейший выпущенный релиз (id=2), а не самый старый (id=1)
    expect(matchReleaseForDeploy(mkDep('main', 'prod', '2026-12-12T10:00:00Z'), releases)?.id).toBe(2);
  });
});

describe('product-versions-actions (оценка сборки, задача в Разбор, комментарии, подписки)', () => {
  const staffViewer = { userId: 7, role: 'member' as const, isStaff: true };
  const clientViewer = { userId: 8, role: 'member' as const, isStaff: false };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.visibleProjectTitles.mockResolvedValue(new Map([[10, 'Team ERP']]));
    mocks.visibleProjectsAmong.mockResolvedValue(new Set([10, 11]));
    mocks.projectsOfProduct.mockResolvedValue([10, 11]);
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[501, 'ERP']]));
    mocks.getFieldPermissions.mockResolvedValue([]);
    mocks.readScopeForRecords.mockResolvedValue(null);
  });

  it('не пускает внешнего пользователя к оценкам, комментариям и подпискам', async () => {
    await expect(saveVersionRating(clientViewer, 10, 'deploy:5', { rating: 'ok' })).rejects.toMatchObject({ status: 403 });
    await expect(addVersionComment(clientViewer, 10, 'deploy:5', 'Привет')).rejects.toMatchObject({ status: 403 });
    await expect(setProductSubscriptions(clientViewer, [10], true)).rejects.toMatchObject({ status: 403 });
  });

  it('требует описание проблемы и заводит задачу в Разбор с валидным P1/P2 (проверено validateFieldData) и advisory-блокировкой', async () => {
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] }) // is_product_root
      .mockResolvedValueOnce({ rows: [{ id: '5', ref: 'v0.7.0-rc2', sha: 'deadbeef1234' }] }); // git_deployments

    await expect(saveVersionRating(staffViewer, 10, 'deploy:5', { rating: 'minor', comment: '   ' }))
      .rejects.toMatchObject({ status: 400 });

    const createdAt = new Date('2026-12-13T09:00:00Z');
    const clientQuery = vi.fn()
      .mockResolvedValueOnce({ rowCount: 1 }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [] }) // re-check live_task_id inside lock
      .mockResolvedValueOnce({ rowCount: 1 }) // dev_intake_state
      .mockResolvedValueOnce({ rowCount: 1 }) // record_actions
      .mockResolvedValueOnce({ rows: [{ id: '91', task_id: '501', created_at: createdAt, updated_at: createdAt }] }); // upsert

    mocks.createRecord.mockImplementation(async (rec: CreationRecord) => {
      await rec[finishRecordCreation]?.({ query: clientQuery } as never, 501);
      return { id: 501 };
    });

    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] }) // is_product_root
      .mockResolvedValueOnce({ rows: [{ id: '5', ref: 'v0.7.0-rc2', sha: 'deadbeef1234' }] }) // git_deployments
      .mockResolvedValueOnce({ rows: [] }) // existing rating
      .mockResolvedValueOnce({ rows: [{ rating: 'minor' }] }) // summary
      .mockResolvedValueOnce({ rows: [{ name: 'Иван П.', kind: 'user' }] }); // userRow

    const res = await saveVersionRating(staffViewer, 10, 'deploy:5', {
      rating: 'minor',
      comment: 'Фильтр сбрасывается после переноса карточки',
      projectId: 11,
    });

    expect(mocks.createRecord).toHaveBeenCalledTimes(1);
    const createdInput = mocks.createRecord.mock.calls[0]![0] as CreationRecord;
    expect(createdInput.projectId).toBe(11);
    expect(createdInput.data).toMatchObject({ _dev: true, foundInRelease: '0.7.0-rc2', severity: 'P2', priority: 2 });
    // Проверяем реальным validateFieldData с опциями миграции 0313
    const severityField = {
      key: 'severity', name: 'Важность', type: 'list',
      options: { hidden: true, _hiddenBy: '0186_task_priority_duplicates', values: ['Низкая', 'Средняя', 'Высокая', 'P0', 'P1', 'P2', 'P3'] },
    } as Parameters<typeof validateFieldData>[0][number];
    expect(() => validateFieldData([severityField], createdInput.data!)).not.toThrow();

    expect(clientQuery).toHaveBeenNthCalledWith(1, expect.stringContaining('pg_advisory_xact_lock'), ['1:10:deploy:5:7']);
    expect(clientQuery).toHaveBeenNthCalledWith(3, expect.stringContaining('INSERT INTO dev_intake_state'), [501, 1]);
    expect(res.createdTask).toEqual({
      id: 501,
      key: 'ERP-501',
      title: '[0.7.0-rc2] Фильтр сбрасывается после переноса карточки',
    });
    expect(res.myRating.taskKey).toBe('ERP-501');
    expect(res.myRating.createdAt).toBe(createdAt.toISOString());
    expect(res.summary).toEqual({ ok: 0, minor: 1, major: 0, total: 1 });
  });

  it('не пишет severity при запрете field_permissions для member и откатывает дубль при гонке двойного клика', async () => {
    mocks.getFieldPermissions.mockResolvedValue([
      { fieldKey: 'severity', role: 'member', canView: true, canEdit: false },
    ]);
    const clientQuery = vi.fn()
      .mockResolvedValueOnce({ rowCount: 1 }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [{ live_task_id: '501' }] }); // гонка: другой запрос уже привязал задачу

    mocks.createRecord.mockImplementation(async (rec: CreationRecord) => {
      // Убеждаемся, что severity опущен из-за field_permissions
      expect(rec.data).not.toHaveProperty('severity');
      expect(rec.data).toMatchObject({ _dev: true, priority: 1 });
      await rec[finishRecordCreation]?.({ query: clientQuery } as never, 502);
      return { id: 502 };
    });

    const createdAt = new Date('2026-12-13T08:00:00Z');
    const updatedAt = new Date('2026-12-13T09:30:00Z');
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] }) // is_product_root
      .mockResolvedValueOnce({ rows: [{ id: '5', ref: 'v0.7.0-rc2', sha: 'deadbeef1234' }] }) // git_deployments
      .mockResolvedValueOnce({ rows: [] }) // initial existing (race window)
      .mockResolvedValueOnce({ rows: [{ id: '91', task_id: '501', created_at: createdAt, updated_at: updatedAt }] }) // fallback update
      .mockResolvedValueOnce({ rows: [{ rating: 'major' }] }) // summary
      .mockResolvedValueOnce({ rows: [{ name: 'Иван П.', kind: 'user' }] }) // userRow
      .mockResolvedValueOnce({ rows: [{ id: '501' }] }); // isTaskVisibleToViewer

    const res = await saveVersionRating(staffViewer, 10, 'deploy:5', { rating: 'major', comment: 'Падает кнопка' });
    expect(res.createdTask).toBeNull();
    expect(res.myRating.taskId).toBe(501);
    expect(res.myRating.taskKey).toBe('ERP-501');
    expect(res.myRating.createdAt).toBe(createdAt.toISOString());
    expect(res.myRating.updatedAt).toBe(updatedAt.toISOString());
  });

  it('очищает ссылку на удалённую в Корзину задачу при обновлении оценки на ok', async () => {
    const createdAt = new Date('2026-12-13T08:00:00Z');
    const updatedAt = new Date('2026-12-13T10:00:00Z');
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] }) // is_product_root
      .mockResolvedValueOnce({ rows: [{ id: '5', ref: 'v0.7.0-rc2', sha: 'deadbeef1234' }] }) // git_deployments
      .mockResolvedValueOnce({ rows: [{ raw_task_id: '501', live_task_id: null }] }) // задача удалена!
      .mockResolvedValueOnce({ rows: [{ id: '92', task_id: null, created_at: createdAt, updated_at: updatedAt }] }) // upsert with clearDeadTask=true
      .mockResolvedValueOnce({ rows: [{ rating: 'ok' }] }) // summary
      .mockResolvedValueOnce({ rows: [{ name: 'Олег Д.', kind: 'user' }] }); // userRow

    const res = await saveVersionRating(staffViewer, 10, 'deploy:5', { rating: 'ok', comment: 'Всё стабильно' });
    expect(mocks.createRecord).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenNthCalledWith(4, expect.stringContaining('WHEN $10::boolean THEN NULL'), [
      1, 10, 'deploy:5', 5, null, 7, 'ok', 'Всё стабильно', null, true,
    ]);
    expect(res.myRating.taskId).toBeNull();
    expect(res.myRating.taskKey).toBeNull();
    expect(res.myRating.createdAt).toBe(createdAt.toISOString());
  });

  it('добавляет комментарий в обсуждение версии', async () => {
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] }) // is_product_root
      .mockResolvedValueOnce({ rows: [{ id: '3', version: '0.7', name: 'Разработка' }] }) // dev_releases
      .mockResolvedValueOnce({ rows: [{ id: '15', created_at: new Date('2026-12-13T10:00:00Z') }] }) // insert comment
      .mockResolvedValueOnce({ rows: [{ name: 'Виктор Б.' }] }); // userRow

    const comment = await addVersionComment(staffViewer, 10, 'release:3', 'Проверяем перенос задач на живых данных');
    expect(comment).toEqual({
      id: 15,
      authorId: 7,
      authorName: 'Виктор Б.',
      body: 'Проверяем перенос задач на живых данных',
      createdAt: '2026-12-13T10:00:00.000Z',
    });
  });

  it('фильтрует скрытые продукты в подписках и не рассылает уведомления по закрытому подпроекту', async () => {
    mocks.visibleProjectsAmong
      .mockResolvedValueOnce(new Set([10])) // requested products
      .mockResolvedValueOnce(new Set([10])); // active filter (999 скрыт)
    mocks.query
      .mockResolvedValueOnce({ rows: [{ project_id: '10' }] }) // roots
      .mockResolvedValueOnce({ rowCount: 1 }) // insert subscriptions
      .mockResolvedValueOnce({ rows: [{ product_id: '10' }, { product_id: '999' }] }); // active includes hidden 999

    const sub = await setProductSubscriptions(staffViewer, [10, 999], true);
    expect(sub.subscribedProductIds).toEqual([10]);

    // Уведомления: подписчик 9 видит подпроект 22, а подписчик 12 — нет
    mocks.query.mockResolvedValueOnce({
      rows: [
        { user_id: '7', role: 'member', is_staff: true },
        { user_id: '9', role: 'member', is_staff: true },
        { user_id: '12', role: 'member', is_staff: true },
      ],
    });
    mocks.visibleProjectsAmong
      .mockResolvedValueOnce(new Set([22])) // user 9 видит проект 22
      .mockResolvedValueOnce(new Set()); // user 12 не видит проект 22
    await notifyProductSubscribers(1, 10, 'Новая сборка «Team ERP» 0.7 выложена на прод', 7, undefined, [22]);
    expect(mocks.notifyMany).toHaveBeenCalledWith(1, [9], 'product_release', 'Новая сборка «Team ERP» 0.7 выложена на прод', 10, undefined);
  });
});
