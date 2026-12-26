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
  wikiVisibleSql: () => 'TRUE',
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

  it('runKbFreshnessTick переводит просроченные статьи и уведомляет владельцев через notifyMany', async () => {
    const crossQuery = vi.fn().mockResolvedValueOnce({ rows: [{ accountId: 1 }] });
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: 101 }], rowCount: 1 }) // marked review_due
      .mockResolvedValueOnce({ rows: [{ id: 102 }], rowCount: 1 }) // marked stale
      .mockResolvedValueOnce({
        rows: [
          { id: 101, title: 'Регламент деплоя', freshnessStatus: 'review_due', recipientId: 5 },
          { id: 102, title: 'Старый гайд', freshnessStatus: 'stale', recipientId: 6 },
        ],
      })
      .mockResolvedValueOnce({ rowCount: 2 }); // set freshness_reminded_at

    const res = await runKbFreshnessTick(crossQuery);
    expect(res).toEqual({
      accountsChecked: 1,
      markedReviewDue: 1,
      markedStale: 1,
      remindersSent: 2,
    });
    expect(mocks.notifyMany).toHaveBeenCalledTimes(2);
    expect(mocks.notifyMany).toHaveBeenNthCalledWith(
      1, 1, [5], 'kb_review_due', expect.stringContaining('Пора проверить'), null, expect.anything(),
    );
    expect(mocks.notifyMany).toHaveBeenNthCalledWith(
      2, 1, [6], 'kb_review_due', expect.stringContaining('устарела'), null, expect.anything(),
    );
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
