// @vitest-environment happy-dom
// Экраны «Версии всех продуктов» и «Страница версии» (GitLab #393).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { ProductVersionsOverview, VersionPageData } from '../api/dev-product-versions';

const m = vi.hoisted(() => ({
  overview: vi.fn(),
  page: vi.fn(),
  rate: vi.fn(),
  addComment: vi.fn(),
  setSubscriptions: vi.fn(),
}));
vi.mock('../api', () => ({ api: { devProductVersions: m } }));

import DevVersionPage from './DevVersionPage.vue';
import DevVersionsView from './DevVersionsView.vue';
import {
  cadenceBarHeights,
  cadenceSummary,
  envTone,
  heroVersionHeading,
  parseVersionKeyParam,
  ratingsLine,
  relativeWhen,
  safeExternalUrl,
} from './product-versions';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
};

const overviewFixture: ProductVersionsOverview = {
  checkedAt: '2026-12-13T18:40:00Z',
  product: null,
  recent: [
    {
      productId: 10,
      productName: 'Team ERP',
      versionKey: 'deploy:102',
      source: 'deploy',
      version: '0.7.0-rc2',
      envKind: 'test',
      envLabel: 'ТЕСТ',
      at: '2026-12-11T16:20:00Z',
      rollback: false,
      ratings: { ok: 3, minor: 1, major: 0, total: 4 },
    },
    {
      productId: 10,
      productName: 'Team ERP',
      versionKey: 'deploy:101',
      source: 'deploy',
      version: '0.6.1',
      envKind: 'prod',
      envLabel: 'ПРОД',
      at: '2026-12-08T12:00:00Z',
      rollback: false,
      ratings: { ok: 6, minor: 0, major: 0, total: 6 },
    },
  ],
  products: [
    {
      productId: 10,
      title: 'Team ERP',
      logoUrl: null,
      projectsCount: 1,
      schemeSummary: 'тест → прод',
      hasTestEnv: true,
      prod: {
        versionKey: 'deploy:101',
        source: 'deploy',
        version: '0.6.1',
        sha: 'abc12345',
        at: '2026-12-08T12:00:00Z',
        envKind: 'prod',
        envLabel: 'ПРОД',
        stageName: 'Прод',
        rollback: false,
        ratings: { ok: 6, minor: 0, major: 0, total: 6 },
        releaseBoardId: 40,
        releaseName: '0.6.1',
        tasksCount: 12,
        waitingReviewCount: null,
        preprodNote: null,
      },
      test: {
        versionKey: 'deploy:102',
        source: 'deploy',
        version: '0.7.0-rc2',
        sha: 'def67890',
        at: '2026-12-11T16:20:00Z',
        envKind: 'test',
        envLabel: 'ТЕСТ',
        stageName: 'Тест',
        rollback: false,
        ratings: { ok: 3, minor: 1, major: 0, total: 4 },
        releaseBoardId: 41,
        releaseName: '0.7 · Разработка как трекер',
        tasksCount: 31,
        waitingReviewCount: 2,
        preprodNote: null,
      },
      inWork: {
        id: 7,
        boardId: 41,
        name: 'Разработка как трекер',
        version: '0.7',
        state: 'active',
        total: 47,
        closed: 29,
        percent: 61,
        endsOn: '2027-01-30',
        forecast: { p50: '2027-01-20', p85: '2027-01-24', historyWeeks: 10, minWeeks: 6 },
      },
      cadence6m: {
        months: [
          { month: '2026-07', label: 'Июл', count: 2 },
          { month: '2026-08', label: 'Авг', count: 1 },
          { month: '2026-09', label: 'Сен', count: 3 },
          { month: '2026-10', label: 'Окт', count: 2 },
          { month: '2026-11', label: 'Ноя', count: 4 },
          { month: '2026-12', label: 'Дек', count: 3 },
        ],
        total: 15,
        avgIntervalDays: 12,
      },
      subscribed: false,
      latestVersions: [
        { versionKey: 'deploy:102', version: '0.7.0-rc2', envKind: 'test', envLabel: 'ТЕСТ', at: '2026-12-11T16:20:00Z', rollback: false },
      ],
    },
  ],
  externalGroups: [
    {
      productId: 20,
      title: 'Продукт · у заказчиков',
      installationsCount: 3,
      projects: [{ id: 21, title: 'Заказчик А', status: 'В работе' }],
      nextReleaseName: '2.4',
    },
  ],
  creatable: [{ id: 10, title: 'Team ERP', gaps: [] }],
  allSubscribed: false,
};

const pageFixture: VersionPageData = {
  productId: 10,
  productName: 'Team ERP',
  versionKey: 'deploy:102',
  source: 'deploy',
  version: '0.7.0-rc2',
  envKind: 'test',
  envLabel: 'ТЕСТ',
  stageName: 'Тест',
  buildTypeLabel: 'тест · сборка-кандидат',
  at: '2026-12-11T16:20:00Z',
  deployedBy: 'Олег Д.',
  rollback: false,
  replaces: { versionKey: 'deploy:100', version: '0.7.0-rc1' },
  currentProd: { versionKey: 'deploy:101', version: '0.6.1', at: '2026-12-08T12:00:00Z' },
  release: {
    id: 7,
    boardId: 41,
    name: 'Разработка как трекер',
    version: '0.7',
    state: 'active',
    total: 47,
    closed: 29,
    percent: 61,
    endsOn: '2027-01-30',
    forecast: { p50: '2027-01-20', p85: '2027-01-24', historyWeeks: 10, minWeeks: 6 },
  },
  timeline: {
    months: [
      { month: '2026-09', label: 'Сентябрь', percent: 0 },
      { month: '2026-10', label: 'Октябрь', percent: 25 },
      { month: '2026-11', label: 'Ноябрь', percent: 50 },
      { month: '2026-12', label: 'Декабрь', percent: 75 },
      { month: '2027-01', label: 'Январь', percent: 100 },
    ],
    points: [
      { versionKey: 'deploy:101', label: '0.6.1', envKind: 'prod', envLabel: 'ПРОД', at: '2026-12-08T12:00:00Z', rollback: false, percent: 80, tasksCount: 12 },
      { versionKey: 'deploy:102', label: '0.7.0-rc2', envKind: 'test', envLabel: 'ТЕСТ', at: '2026-12-11T16:20:00Z', rollback: false, percent: 84, tasksCount: 9 },
    ],
  },
  recentChips: [
    { versionKey: 'deploy:101', version: '0.6.1', envKind: 'prod', envLabel: 'ПРОД', at: '2026-12-08T12:00:00Z', rollback: false, subtitle: null },
  ],
  changes: {
    added: [{ id: 341, key: 'ERP-341', title: 'Переключатель проекта в шапке', statusKey: 'done', statusName: 'Готово', closed: true, waitingCheck: false, mrIids: [221] }],
    fixed: [{ id: 336, key: 'ERP-336', title: 'Просроченная задача не подсвечивалась', statusKey: 'review', statusName: 'На проверке', closed: false, waitingCheck: true, mrIids: [] }],
    total: 2,
    waitingCheck: 1,
    sourceNote: 'список собран из задач выкладки',
  },
  ratings: {
    summary: { ok: 3, minor: 1, major: 0, total: 4 },
    myRating: null,
    items: [
      {
        id: 1,
        userId: 5,
        userName: 'Иван П.',
        isAgent: false,
        rating: 'minor',
        comment: 'Сбрасывается фильтр на доске',
        createdAt: '2026-12-12T09:00:00Z',
        updatedAt: '2026-12-12T09:00:00Z',
        taskId: 446,
        taskKey: 'ERP-446',
      },
    ],
  },
  comments: [
    { id: 10, authorId: 2, authorName: 'Виктор Б.', body: 'Проверяем перенос на живых данных', createdAt: '2026-12-12T10:00:00Z' },
  ],
  meta: {
    productName: 'Team ERP',
    version: '0.7.0-rc2',
    buildType: 'тест · сборка-кандидат',
    deployedAt: '2026-12-11T16:20:00Z',
    releaseLabel: '0.7 · Разработка как трекер',
    tasksCount: 2,
    mrCount: 1,
    branch: 'release/0.7',
    sha: 'def6789012',
    commitUrl: 'https://git.example.com/avateam/avateam/-/commit/def6789012',
    repoName: 'avateam/avateam',
  },
  next: {
    releaseBoardId: 41,
    releaseName: 'Разработка как трекер',
    releaseVersion: '0.7',
    openTasks: 18,
    totalTasks: 47,
    waitingReview: 1,
    endsOn: '2027-01-30',
    forecast: { p50: '2027-01-20', p85: '2027-01-24', historyWeeks: 10, minWeeks: 6 },
  },
  others: [
    { versionKey: 'deploy:101', version: '0.6.1', envKind: 'prod', envLabel: 'ПРОД', at: '2026-12-08T12:00:00Z', rollback: false, subtitle: '12 задач' },
  ],
  subscribed: false,
  projects: [{ id: 10, title: 'Team ERP' }],
};

describe('product-versions (чистые хелперы UI)', () => {
  it('форматирует время, оценки, частоту и проверяет URL', () => {
    const now = new Date('2026-12-13T18:00:00');
    expect(parseVersionKeyParam('deploy:12')).toBe('deploy:12');
    expect(parseVersionKeyParam('bad')).toBeNull();
    expect(envTone('prod')).toBe('success');
    expect(envTone('test', true)).toBe('danger');
    expect(relativeWhen('2026-12-13T10:00:00', now)).toBe('сегодня');
    expect(relativeWhen('2026-12-12T10:00:00', now)).toBe('вчера');
    expect(relativeWhen('2026-12-11T10:00:00', now)).toBe('позавчера');
    expect(relativeWhen('2026-12-08T10:00:00', now)).toBe('5 дней назад');
    expect(ratingsLine({ ok: 0, minor: 0, major: 0, total: 0 })).toBe('оценок ещё нет');
    expect(ratingsLine({ ok: 6, minor: 0, major: 0, total: 6 })).toBe('работает · 6 оценок');
    expect(ratingsLine({ ok: 3, minor: 1, major: 0, total: 4 }, true)).toBe('работает · 3, мелкие проблемы · 1');
    expect(cadenceSummary({ months: [], total: 15, avgIntervalDays: 12 })).toBe('15 выпусков · раз в 12 дней');
    expect(cadenceBarHeights([{ month: '2026-11', label: 'Ноя', count: 0 }, { month: '2026-12', label: 'Дек', count: 4 }])).toEqual([3, 28]);
    expect(heroVersionHeading('0.7.0-rc2')).toBe('v0.7.0-rc2');
    expect(heroVersionHeading('abc12345')).toBe('abc12345');
    expect(safeExternalUrl('https://git.example.com/x')).toBe('https://git.example.com/x');
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('DevVersionsView & DevVersionPage', () => {
  let app: App | null = null;
  let host: HTMLElement;

  beforeEach(() => {
    vi.clearAllMocks();
    m.overview.mockResolvedValue(structuredClone(overviewFixture));
    m.page.mockResolvedValue({ version: structuredClone(pageFixture) });
    m.setSubscriptions.mockResolvedValue({ subscribedProductIds: [10] });
    m.rate.mockResolvedValue({
      summary: { ok: 3, minor: 2, major: 0, total: 5 },
      myRating: {
        id: 2, userId: 7, userName: 'Олег Д.', isAgent: false, rating: 'minor',
        comment: 'Не грузится список', createdAt: '2026-12-14T10:00:00Z', updatedAt: '2026-12-14T10:00:00Z',
        taskId: 501, taskKey: 'ERP-501',
      },
      createdTask: { id: 501, key: 'ERP-501', title: '[0.7.0-rc2] Не грузится список' },
    });
    m.addComment.mockResolvedValue({
      comment: { id: 11, authorId: 7, authorName: 'Олег Д.', body: 'Готовим rc3', createdAt: '2026-12-14T11:00:00Z' },
    });
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    document.body.replaceChildren();
  });

  it('DevVersionsView показывает свежие выпуски, таблицу продуктов, фильтр и подписку', async () => {
    const openedVersion = vi.fn();
    const openedRelease = vi.fn();
    host = document.body.appendChild(document.createElement('div'));
    app = createApp({
      render: () => h(DevVersionsView, {
        projectId: null,
        onOpenVersion: openedVersion,
        onOpenRelease: openedRelease,
      }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="versions-recent"]')?.textContent).toContain('0.7.0-rc2');
    expect(host.querySelector('[data-test="product-version-row-10"]')?.textContent).toContain('15 выпусков · раз в 12 дней');
    expect(host.querySelector('[data-test="external-version-row"]')?.textContent).toContain('Продукт · у заказчиков');

    host.querySelector<HTMLButtonElement>('[data-test="recent-card-10-deploy:102"]')!.click();
    expect(openedVersion).toHaveBeenCalledWith(10, 'deploy:102');

    host.querySelector<HTMLButtonElement>('[data-test="versions-subscribe-all"]')!.click();
    await flush();
    expect(m.setSubscriptions).toHaveBeenCalledWith([10], true);
    expect(host.querySelector('[data-test="versions-subscribe-all"]')?.textContent).toContain('Вы подписаны');
  });

  it('DevVersionPage показывает изменения, сохраняет оценку с задачей в Разбор и отправляет комментарий', async () => {
    const openedRecord = vi.fn();
    host = document.body.appendChild(document.createElement('div'));
    app = createApp({
      render: () => h(DevVersionPage, {
        productId: 10,
        versionKey: 'deploy:102',
        onOpenRecord: openedRecord,
      }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="version-heading"]')?.textContent?.trim()).toBe('v0.7.0-rc2');
    expect(host.querySelector('[data-test="version-changes-added"]')?.textContent).toContain('ERP-341 · MR 221');
    expect(host.querySelector('[data-test="version-changes-fixed"]')?.textContent).toContain('ждёт проверки');
    expect(host.querySelector('[data-test="version-meta"]')?.textContent).toContain('release/0.7');

    // Оценка «Мелкие проблемы» -> форма -> отправка -> задача ERP-501
    host.querySelector<HTMLButtonElement>('[data-test="rate-btn-minor"]')!.click();
    await flush();
    const input = host.querySelector<HTMLTextAreaElement>('[data-test="rate-comment-input"]')!;
    input.value = 'Не грузится список';
    input.dispatchEvent(new Event('input'));
    await flush();
    host.querySelector<HTMLFormElement>('[data-test="rate-form"]')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();

    expect(m.rate).toHaveBeenCalledWith(10, 'deploy:102', {
      rating: 'minor',
      comment: 'Не грузится список',
      projectId: 10,
    });
    expect(host.querySelector('[data-test="version-ratings-list"]')?.textContent).toContain('ERP-501');

    // Комментарий в обсуждение
    host.querySelector<HTMLButtonElement>('[data-test="version-comment-open"]')!.click();
    await flush();
    const cInput = host.querySelector<HTMLTextAreaElement>('[data-test="version-comment-input"]')!;
    cInput.value = 'Готовим rc3';
    cInput.dispatchEvent(new Event('input'));
    await flush();
    host.querySelector<HTMLFormElement>('[data-test="version-comment-form"]')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();

    expect(m.addComment).toHaveBeenCalledWith(10, 'deploy:102', 'Готовим rc3');
    expect(host.querySelector('[data-test="version-comments"]')?.textContent).toContain('Готовим rc3');
  });
});
