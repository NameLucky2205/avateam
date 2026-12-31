// Юнит- и HTTP-тесты актуальности, владения, фонового тика, ранжирования поиска
// и панели «Здоровье базы» (GitLab #309).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  canReadHelpdeskKnowledge: vi.fn(),
  notifyMany: vi.fn(),
  assertProjectAccess: vi.fn(),
  visibleProjectTitles: vi.fn(),
  assertWikiEditable: vi.fn(),
  assertWikiReadable: vi.fn(),
  assertWikiStaff: vi.fn(),
  wikiVisibleSql: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: async <T>(fn: (c: { query: typeof mocks.txQuery }) => Promise<T>): Promise<T> => fn({ query: mocks.txQuery }),
  runWithAccount: async <T>(_acc: number, fn: () => Promise<T>): Promise<T> => fn(),
}));

vi.mock('../metamodel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../metamodel.js')>()),
  accountId: mocks.accountId,
}));

vi.mock('../helpdesk/knowledge-access.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../helpdesk/knowledge-access.js')>()),
  canReadHelpdeskKnowledge: mocks.canReadHelpdeskKnowledge,
}));

vi.mock('../notifications.js', () => ({
  notifyMany: mocks.notifyMany,
}));

vi.mock('../dev/project-access.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../dev/project-access.js')>()),
  assertProjectAccess: mocks.assertProjectAccess,
}));

vi.mock('../dev/visible-projects.js', () => ({
  visibleProjectTitles: mocks.visibleProjectTitles,
}));

vi.mock('../dev/wiki-access.js', () => ({
  assertWikiEditable: mocks.assertWikiEditable,
  assertWikiReadable: mocks.assertWikiReadable,
  assertWikiStaff: mocks.assertWikiStaff,
  editGrantWikiIdsSql: () => '(SELECT page_id FROM dev_wiki_access WHERE level = \'edit\')',
  wikiVisibleSql: mocks.wikiVisibleSql,
}));

import {
  bulkAssignPageOwner,
  getKbHealth,
  runKbFreshnessTick,
  updatePageOwnership,
  verifyPageFreshness,
} from './freshness.js';
import { kbHealthRouter } from '../routes/kb-health-routes.js';
import { buildWikiSearchSql, FRESHNESS_RANK_BOOST } from '../dev/wiki-search.js';

const ADMIN: Viewer = { userId: 1, role: 'admin', isStaff: true };
const MEMBER: Viewer = { userId: 5, role: 'member', isStaff: true };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.accountId.mockResolvedValue(1);
  mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
  mocks.notifyMany.mockResolvedValue(undefined);
  mocks.assertProjectAccess.mockResolvedValue(undefined);
  mocks.visibleProjectTitles.mockResolvedValue(new Map([[10, 'Платформа']]));
  mocks.assertWikiEditable.mockResolvedValue({ createdBy: 1, ownerId: 1, space: 'wiki', restricted: false });
  mocks.assertWikiReadable.mockResolvedValue({ createdBy: 1, ownerId: 1, space: 'wiki', restricted: false });
  mocks.assertWikiStaff.mockReturnValue(undefined);
  mocks.wikiVisibleSql.mockReturnValue('TRUE');
});

describe('knowledge/freshness (#309)', () => {
  it('updatePageOwnership назначает владельца и пересчитывает review_due_at от reviewIntervalDays', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ verifiedAt: '2026-12-01T00:00:00.000Z', reviewDueAt: null, reviewIntervalDays: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Анна Смирнова' }] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{
          pageId: 33,
          ownerId: 5,
          ownerName: 'Анна Смирнова',
          freshnessStatus: 'verified',
          verifiedAt: '2026-12-01T00:00:00.000Z',
          reviewDueAt: '2027-03-01T00:00:00.000Z',
          reviewIntervalDays: 90,
          viewCount: 12,
          lastViewedAt: '2026-12-15T10:00:00.000Z',
        }],
      });

    const info = await updatePageOwnership(33, { ownerId: 5, reviewIntervalDays: 90 }, ADMIN);
    expect(info.ownerId).toBe(5);
    expect(info.ownerName).toBe('Анна Смирнова');
    expect(info.reviewIntervalDays).toBe(90);
    const updateCall = mocks.txQuery.mock.calls[2];
    expect(String(updateCall?.[0])).toContain('owner_id =');
    expect(String(updateCall?.[0])).toContain('review_interval_days =');
    expect(String(updateCall?.[0])).toContain('review_due_at =');
  });

  it('#594: выбор «Без срока пересмотра» (reviewIntervalDays: null) очищает review_due_at, выводит статью из просрочки и сбрасывает напоминание', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({
        rows: [{
          verifiedAt: '2026-01-01T00:00:00.000Z',
          reviewDueAt: '2026-04-01T00:00:00.000Z',
          reviewIntervalDays: 90,
          freshnessStatus: 'stale',
        }],
      })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{
          pageId: 33,
          ownerId: 5,
          ownerName: 'Анна Смирнова',
          freshnessStatus: 'verified',
          verifiedAt: '2026-01-01T00:00:00.000Z',
          reviewDueAt: null,
          reviewIntervalDays: null,
          viewCount: 12,
          lastViewedAt: null,
        }],
      });

    const info = await updatePageOwnership(33, { reviewIntervalDays: null }, ADMIN);
    expect(info.reviewIntervalDays).toBeNull();
    expect(info.reviewDueAt).toBeNull();
    expect(info.freshnessStatus).toBe('verified');

    const updateCall = mocks.txQuery.mock.calls[1];
    const sql = String(updateCall?.[0]);
    const params = updateCall?.[1] as unknown[];
    expect(sql).toContain('review_interval_days =');
    expect(sql).toContain('review_due_at =');
    expect(sql).toContain('freshness_status =');
    expect(sql).toContain('freshness_reminded_at = NULL');
    expect(params).toContain(null);
    expect(params).toContain('verified');
  });

  it('#595: смена владельца непроверенной статьи при неизменном reviewIntervalDays не сдвигает review_due_at', async () => {
    const existingDue = '2026-05-01T00:00:00.000Z';
    mocks.txQuery
      .mockResolvedValueOnce({
        rows: [{
          verifiedAt: null,
          reviewDueAt: existingDue,
          reviewIntervalDays: 90,
          freshnessStatus: 'unverified',
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: 7, name: 'Иван Петров' }] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{
          pageId: 33,
          ownerId: 7,
          ownerName: 'Иван Петров',
          freshnessStatus: 'unverified',
          verifiedAt: null,
          reviewDueAt: existingDue,
          reviewIntervalDays: 90,
          viewCount: 3,
          lastViewedAt: null,
        }],
      });

    const info = await updatePageOwnership(33, { ownerId: 7, reviewIntervalDays: 90 }, ADMIN);
    expect(info.ownerId).toBe(7);
    expect(info.reviewDueAt).toBe(existingDue);

    const updateCall = mocks.txQuery.mock.calls[2];
    const sql = String(updateCall?.[0]);
    expect(sql).toContain('owner_id =');
    expect(sql).not.toContain('review_due_at =');
  });

  it('#595: изменение периода проверки у непроверенной статьи пересчитывает срок от исходной точки расписания, а не от текущей даты', async () => {
    const now = Date.now();
    const dayMs = 86_400_000;
    // Исходно: срок был 10 дней назад при периоде 30 дней => базовая точка 40 дней назад.
    const oldDue = new Date(now - 10 * dayMs);
    mocks.txQuery
      .mockResolvedValueOnce({
        rows: [{
          verifiedAt: null,
          reviewDueAt: oldDue.toISOString(),
          reviewIntervalDays: 30,
          freshnessStatus: 'review_due',
        }],
      })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{
          pageId: 33,
          ownerId: 5,
          ownerName: 'Анна Смирнова',
          freshnessStatus: 'unverified',
          verifiedAt: null,
          reviewDueAt: new Date(now + 50 * dayMs).toISOString(),
          reviewIntervalDays: 90,
          viewCount: 3,
          lastViewedAt: null,
        }],
      });

    await updatePageOwnership(33, { reviewIntervalDays: 90 }, ADMIN);

    const updateCall = mocks.txQuery.mock.calls[1];
    const sql = String(updateCall?.[0]);
    const params = updateCall?.[1] as unknown[];
    const nextDue = params.find((p): p is Date => p instanceof Date);
    expect(nextDue).toBeDefined();
    // Базовая точка (now - 40d) + 90d = now + 50d (а не now + 90d!).
    const diffDaysFromNow = (nextDue!.getTime() - now) / dayMs;
    expect(diffDaysFromNow).toBeGreaterThan(49.5);
    expect(diffDaysFromNow).toBeLessThan(50.5);
    expect(sql).toContain('freshness_status =');
    expect(sql).toContain('freshness_reminded_at = NULL');
    expect(params).toContain('unverified');
  });

  it('#596: увеличение reviewIntervalDays переносит review_due_at в будущее и выводит статью из stale в verified со сбросом напоминания', async () => {
    const now = Date.now();
    const dayMs = 86_400_000;
    const verifiedAt = new Date(now - 70 * dayMs).toISOString();
    const oldDueAt = new Date(now - 40 * dayMs).toISOString();
    mocks.txQuery
      .mockResolvedValueOnce({
        rows: [{
          verifiedAt,
          reviewDueAt: oldDueAt,
          reviewIntervalDays: 30,
          freshnessStatus: 'stale',
        }],
      })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{
          pageId: 33,
          ownerId: 5,
          ownerName: 'Анна Смирнова',
          freshnessStatus: 'verified',
          verifiedAt,
          reviewDueAt: new Date(now + 110 * dayMs).toISOString(),
          reviewIntervalDays: 180,
          viewCount: 15,
          lastViewedAt: null,
        }],
      });

    const info = await updatePageOwnership(33, { reviewIntervalDays: 180 }, ADMIN);
    expect(info.freshnessStatus).toBe('verified');

    const updateCall = mocks.txQuery.mock.calls[1];
    const sql = String(updateCall?.[0]);
    const params = updateCall?.[1] as unknown[];
    expect(sql).toContain('review_due_at =');
    expect(sql).toContain('freshness_status =');
    expect(sql).toContain('freshness_reminded_at = NULL');
    expect(params).toContain('verified');
  });

  it('verifyPageFreshness подтверждает актуальность, сбрасывает напоминание и закрывает открытые замечания', async () => {
    mocks.assertWikiReadable.mockResolvedValueOnce({ createdBy: 99, ownerId: 5, space: 'wiki', restricted: false });
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ reviewIntervalDays: 60, ownerId: 5 }] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 2 }) // resolve outdated feedback
      .mockResolvedValueOnce({
        rows: [{
          pageId: 33,
          ownerId: 5,
          ownerName: 'Анна Смирнова',
          freshnessStatus: 'verified',
          verifiedAt: '2026-12-16T05:00:00.000Z',
          reviewDueAt: '2027-02-14T05:00:00.000Z',
          reviewIntervalDays: 60,
          viewCount: 7,
          lastViewedAt: '2026-12-16T04:00:00.000Z',
        }],
      });

    const info = await verifyPageFreshness(33, { resolveOutdatedFeedback: true }, MEMBER);
    expect(info.freshnessStatus).toBe('verified');
    expect(info.reviewIntervalDays).toBe(60);
    expect(String(mocks.txQuery.mock.calls[1]?.[0])).toContain("freshness_status = 'verified'");
    expect(String(mocks.txQuery.mock.calls[1]?.[0])).toContain('freshness_reminded_at = NULL');
    expect(String(mocks.txQuery.mock.calls[2]?.[0])).toContain('UPDATE kb_article_feedback');
  });

  it('verifyPageFreshness отклоняет сотрудника, не являющегося владельцем или автором (403)', async () => {
    mocks.assertWikiReadable.mockResolvedValueOnce({ createdBy: 99, ownerId: 88, space: 'wiki', restricted: false });
    await expect(verifyPageFreshness(33, {}, MEMBER)).rejects.toMatchObject({ status: 403 });
  });

  it('bulkAssignPageOwner разрешено только администратору и массово назначает владельца', async () => {
    await expect(
      bulkAssignPageOwner({ pageIds: [1, 2], ownerId: 5 }, MEMBER),
    ).rejects.toMatchObject({ status: 403 });

    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Анна Смирнова' }] })
      .mockResolvedValueOnce({ rows: [{ id: 1 }, { id: 2 }] });

    const res = await bulkAssignPageOwner({ pageIds: [1, 2, 1], ownerId: 5, reviewIntervalDays: 90 }, ADMIN);
    expect(res).toEqual({
      updatedCount: 2,
      pageIds: [1, 2],
      ownerId: 5,
      ownerName: 'Анна Смирнова',
    });
  });

  it('runKbFreshnessTick восстанавливает будущие сроки (#596), переводит просроченные и уведомляет активных владельцев (#592)', async () => {
    const crossQuery = vi.fn().mockResolvedValueOnce({ rows: [{ accountId: 1 }] });
    mocks.txQuery
      .mockResolvedValueOnce({ rowCount: 1 }) // heal review_due/stale with future review_due_at (#596)
      .mockResolvedValueOnce({ rows: [{ id: 101 }], rowCount: 1 }) // marked review_due
      .mockResolvedValueOnce({ rows: [{ id: 102 }], rowCount: 1 }) // marked stale
      .mockResolvedValueOnce({
        rows: [
          { id: 101, title: 'Регламент деплоя', freshnessStatus: 'review_due', recipientId: 5, recipientRole: 'member' },
          { id: 102, title: 'Старый гайд', freshnessStatus: 'stale', recipientId: 6, recipientRole: 'admin' },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ id: 101 }] }) // readablePageIdsForRecipient(user 5)
      .mockResolvedValueOnce({ rows: [{ id: 102 }] }) // readablePageIdsForRecipient(user 6)
      .mockResolvedValueOnce({ rowCount: 2 }); // set freshness_reminded_at

    const res = await runKbFreshnessTick(crossQuery);
    expect(res).toEqual({
      accountsChecked: 1,
      markedReviewDue: 1,
      markedStale: 1,
      remindersSent: 2,
    });
    const healSql = String(mocks.txQuery.mock.calls[0]?.[0] ?? '');
    expect(healSql).toContain('review_due_at > now()');
    expect(healSql).toContain('freshness_reminded_at = NULL');

    const notifySql = String(mocks.txQuery.mock.calls[3]?.[0] ?? '');
    expect(notifySql).toContain("ou.status = 'active'");
    expect(notifySql).toContain('ou.is_staff = true');
    expect(notifySql).toContain('AS "recipientRole"');
    expect(notifySql).toContain('FOR UPDATE OF p SKIP LOCKED');

    const memberVisibilitySql = String(mocks.txQuery.mock.calls[4]?.[0] ?? '');
    expect(memberVisibilitySql).toContain('helpdesk.knowledge.access');
    expect(mocks.txQuery.mock.calls[4]?.[1]).toEqual([1, [101], 5]);
    const adminVisibilitySql = String(mocks.txQuery.mock.calls[5]?.[0] ?? '');
    expect(adminVisibilitySql).not.toContain('helpdesk.knowledge.access');
    expect(mocks.txQuery.mock.calls[5]?.[1]).toEqual([1, [102]]);
    expect(mocks.wikiVisibleSql).toHaveBeenCalledWith('p.id', '$1', { userId: 5, role: 'member' });
    expect(mocks.wikiVisibleSql).toHaveBeenCalledWith('p.id', '$1', { userId: 6, role: 'admin' });

    expect(mocks.notifyMany).toHaveBeenCalledTimes(2);
    expect(mocks.notifyMany).toHaveBeenNthCalledWith(
      1, 1, [5], 'kb_review_due', expect.stringContaining('Пора проверить'), null, expect.anything(),
    );
    expect(mocks.notifyMany).toHaveBeenNthCalledWith(
      2, 1, [6], 'kb_review_due', expect.stringContaining('устарела'), null, expect.anything(),
    );
  });

  it('runKbFreshnessTick не уведомляет владельца/автора, у которого отозван доступ к странице', async () => {
    const crossQuery = vi.fn().mockResolvedValueOnce({ rows: [{ accountId: 1 }] });
    mocks.txQuery
      .mockResolvedValueOnce({ rowCount: 0 }) // heal
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // review_due
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // stale
      .mockResolvedValueOnce({
        rows: [
          { id: 201, title: 'Закрытый секрет', freshnessStatus: 'review_due', recipientId: 5, recipientRole: 'member' },
          { id: 202, title: 'Открытая статья', freshnessStatus: 'stale', recipientId: 5, recipientRole: 'member' },
          { id: 203, title: 'Чужой приватный проект', freshnessStatus: 'stale', recipientId: 6, recipientRole: 'admin' },
        ],
      })
      // У user 5 доступ сохранился только к 202 (201 стала admin_only/restricted/helpdesk),
      // у admin 6 доступа к 203 нет (чужой приватный проект).
      .mockResolvedValueOnce({ rows: [{ id: 202 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1 }); // set freshness_reminded_at только для [202]

    const res = await runKbFreshnessTick(crossQuery);
    expect(res).toEqual({
      accountsChecked: 1,
      markedReviewDue: 0,
      markedStale: 0,
      remindersSent: 1,
    });
    expect(mocks.notifyMany).toHaveBeenCalledTimes(1);
    expect(mocks.notifyMany).toHaveBeenCalledWith(
      1, [5], 'kb_review_due', expect.stringContaining('Открытая статья'), null, expect.anything(),
    );
    expect(mocks.txQuery.mock.calls[6]?.[1]).toEqual([1, [202]]);
  });

  it('buildWikiSearchSql повышает verified (* 1.25) и понижает stale (* 0.65)', () => {
    const built = buildWikiSearchSql({ acc: 1, q: 'деплой', viewer: ADMIN, space: 'wiki', projectId: 10 });
    expect(FRESHNESS_RANK_BOOST).toEqual({ verified: 1.25, stale: 0.65 });
    expect(built.sql).toContain("WHEN 'verified' THEN 1.25");
    expect(built.sql).toContain("WHEN 'stale' THEN 0.65");
    expect(built.sql).toContain('p.project_id = $5');
    expect(built.params).toContain(10);
  });

  it('getKbHealth раскладывает статьи по 5 категориям: overdue, ownerless, zeroViews, orphans, openOutdatedFeedback', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [
        {
          id: 10, title: 'Просроченная статья', space: 'wiki', projectId: 10, ownerId: 5, ownerName: 'Анна',
          freshnessStatus: 'stale', verifiedAt: '2025-01-01T00:00:00.000Z', reviewDueAt: '2025-04-01T00:00:00.000Z',
          reviewIntervalDays: 90, viewCount: 15, lastViewedAt: '2026-12-10T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z', openOutdatedCount: 2, lastOutdatedComment: 'Ссылки сломались',
          hasAnyLink: true, canEdit: true,
        },
        {
          id: 11, title: 'Бесхозная сирота из Weeek', space: 'wiki', projectId: null, ownerId: null, ownerName: null,
          freshnessStatus: 'unverified', verifiedAt: null, reviewDueAt: null,
          reviewIntervalDays: null, viewCount: 0, lastViewedAt: null,
          updatedAt: '2026-09-01T00:00:00.000Z', openOutdatedCount: 0, lastOutdatedComment: null,
          hasAnyLink: false, canEdit: true,
        },
        {
          id: 12, title: 'Свежий регламент', space: 'wiki', projectId: 10, ownerId: 5, ownerName: 'Анна',
          freshnessStatus: 'verified', verifiedAt: '2026-12-15T00:00:00.000Z', reviewDueAt: '2027-03-15T00:00:00.000Z',
          reviewIntervalDays: 90, viewCount: 42, lastViewedAt: '2026-12-16T00:00:00.000Z',
          updatedAt: '2026-12-15T00:00:00.000Z', openOutdatedCount: 0, lastOutdatedComment: null,
          hasAnyLink: true, canEdit: true,
        },
      ],
    });

    const report = await getKbHealth(ADMIN, { space: 'wiki' });
    expect(report.totals).toEqual({
      totalPages: 3,
      verifiedPages: 1,
      overdueCount: 1,
      ownerlessCount: 1,
      zeroViewsCount: 1,
      orphansCount: 1,
      openOutdatedFeedbackCount: 1,
    });
    expect(report.overdue.map((p) => p.id)).toEqual([10]);
    expect(report.overdue[0]?.projectName).toBe('Платформа');
    expect(report.ownerless.map((p) => p.id)).toEqual([11]);
    expect(report.zeroViews.map((p) => p.id)).toEqual([11]);
    expect(report.orphans.map((p) => p.id)).toEqual([11]);
    expect(report.openOutdatedFeedback.map((p) => p.id)).toEqual([10]);
    expect(report.openOutdatedFeedback[0]?.lastOutdatedComment).toBe('Ссылки сломались');
    expect(report.canBulkAssign).toBe(true);
  });

  it('getKbHealth включает явные права edit из dev_wiki_access в выражение canEdit для участника', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    await getKbHealth(MEMBER, { space: 'wiki' });
    const sql = String(mocks.query.mock.calls[0]?.[0] ?? '');
    expect(sql).toContain("dev_wiki_access WHERE level = 'edit'");
  });
});

describe('HTTP маршруты kbHealthRouter', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { userId: 1, accountId: 1, role: 'admin', login: 'admin', isStaff: true } as never;
    next();
  });
  app.use('/api', kbHealthRouter);

  let server: Server;
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
        resolve();
      });
    });
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('GET /api/kb/health отдаёт отчёт с Cache-Control: private, no-store', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    const res = await fetch(`${base}/api/kb/health?space=wiki`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = await res.json() as { totals: { totalPages: number } };
    expect(body.totals.totalPages).toBe(0);
  });

  it('POST /api/kb/pages/bulk-assign-owner не перехватывается :id и назначает владельца', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Анна' }] })
      .mockResolvedValueOnce({ rows: [{ id: 10 }, { id: 11 }] });
    const res = await fetch(`${base}/api/kb/pages/bulk-assign-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageIds: [10, 11], ownerId: 5, reviewIntervalDays: 90 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updatedCount: 2, pageIds: [10, 11], ownerId: 5, ownerName: 'Анна' });
  });
});
