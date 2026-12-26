import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  canReadHelpdeskKnowledge: vi.fn(),
  notifyMany: vi.fn(),
  assertWikiEditable: vi.fn(),
  assertWikiReadable: vi.fn(),
  assertWikiStaff: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId, accountTimezone: vi.fn() }));
vi.mock('../helpdesk/knowledge-access.js', () => ({
  canReadHelpdeskKnowledge: mocks.canReadHelpdeskKnowledge,
}));
vi.mock('../notifications.js', () => ({
  notifyMany: mocks.notifyMany,
}));
vi.mock('../dev/wiki-access.js', () => ({
  assertWikiEditable: mocks.assertWikiEditable,
  assertWikiReadable: mocks.assertWikiReadable,
  assertWikiStaff: mocks.assertWikiStaff,
  wikiVisibleSql: () => 'TRUE',
}));

import {
  acknowledgePage,
  createOnboardingPack,
  getKbFeedbackStats,
  listOnboardingPacks,
  requestPageAcknowledgements,
  resolveArticleFeedback,
  submitArticleFeedback,
} from './engagement.js';

const adminViewer = { userId: 1, role: 'admin' as const, isStaff: true };
const memberViewer = { userId: 5, role: 'member' as const, isStaff: true };

describe('knowledge/engagement (#438 & #439)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
    mocks.notifyMany.mockResolvedValue(undefined);
    mocks.assertWikiEditable.mockResolvedValue({ createdBy: 1, space: 'wiki', restricted: false });
    mocks.assertWikiReadable.mockResolvedValue({ createdBy: 1, space: 'wiki', restricted: false });
    mocks.assertWikiStaff.mockReturnValue(undefined);
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => unknown) => fn({ query: mocks.txQuery }));
  });

  it('requestPageAcknowledgements увеличивает revision_version и уведомляет получателей', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '5' }, { id: '6' }] }) // assertUsersInAccount
      .mockResolvedValueOnce({
        rows: [{
          id: '12', pageId: '33', revisionVersion: 2, requestedBy: '1',
          requestedByName: 'Админ', requestedAt: '2026-12-15T10:00:00.000Z', note: 'Обновили регламент деплоя',
        }],
      })
      .mockResolvedValueOnce({
        rows: [
          { requestId: '12', userId: '5', userName: 'Анна', acknowledgedAt: null },
          { requestId: '12', userId: '6', userName: 'Борис', acknowledgedAt: null },
        ],
      });

    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [{ title: 'Регламент выкладки' }] })
      .mockResolvedValueOnce({ rows: [{ nextVersion: 2 }] })
      .mockResolvedValueOnce({ rows: [{ id: '12' }] })
      .mockResolvedValueOnce({ rowCount: 2 });

    const req = await requestPageAcknowledgements(33, { userIds: [5, 6], note: 'Обновили регламент деплоя' }, adminViewer);
    expect(req.revisionVersion).toBe(2);
    expect(req.totalCount).toBe(2);
    expect(req.pendingCount).toBe(2);
    expect(mocks.notifyMany).toHaveBeenCalledWith(
      1,
      [5, 6],
      'kb_ack_requested',
      expect.stringContaining('ред. 2'),
      null,
      expect.anything(),
    );
  });

  it('acknowledgePage отмечает «Ознакомлен» для текущего пользователя', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '12' }] }) // latest request
      .mockResolvedValueOnce({ rowCount: 1 }); // upsert receipt

    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          id: '12', pageId: '33', revisionVersion: 2, requestedBy: '1',
          requestedByName: 'Админ', requestedAt: '2026-12-15T10:00:00.000Z', note: '',
        }],
      })
      .mockResolvedValueOnce({
        rows: [
          { requestId: '12', userId: '5', userName: 'Анна', acknowledgedAt: '2026-12-15T12:00:00.000Z' },
          { requestId: '12', userId: '6', userName: 'Борис', acknowledgedAt: null },
        ],
      });

    const summary = await acknowledgePage(33, memberViewer);
    expect(summary.myPending).toBe(false);
    expect(summary.myAcknowledgedAt).toBe('2026-12-15T12:00:00.000Z');
    expect(summary.latestRequest?.acknowledgedCount).toBe(1);
    expect(summary.latestRequest?.pendingCount).toBe(1);
  });

  it('createOnboardingPack запрещён обычному участнику и доступен администратору', async () => {
    await expect(
      createOnboardingPack({ roleKey: 'dev', title: 'Старт разработчика', pageIds: [33] }, memberViewer),
    ).rejects.toMatchObject({ status: 403 });

    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '33' }] }) // assertReadablePagesInAccount
      .mockResolvedValueOnce({ rows: [{ id: '4' }] }) // INSERT pack
      .mockResolvedValueOnce({
        rows: [{
          id: '4', roleKey: 'dev', title: 'Старт разработчика', pageIds: [33],
          createdBy: '1', createdByName: 'Админ', updatedAt: '2026-12-15T10:00:00.000Z',
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: '33', title: 'Настройка окружения', space: 'wiki' }] })
      .mockResolvedValueOnce({ rows: [{ pageId: '33' }] }); // ackedPageIds

    const pack = await createOnboardingPack({ roleKey: 'dev', title: 'Старт разработчика', pageIds: [33] }, adminViewer);
    expect(pack.id).toBe(4);
    expect(pack.completedCount).toBe(1);
    expect(pack.percent).toBe(100);
  });

  it('listOnboardingPacks скрывает недоступные страницы и считает прогресс новичка', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          id: '4', roleKey: 'support', title: 'Адаптация ТП', pageIds: [10, 11, 999],
          createdBy: '1', createdByName: 'Админ', updatedAt: '2026-12-15T10:00:00.000Z',
        }],
      })
      .mockResolvedValueOnce({
        rows: [
          { id: '10', title: 'Первая линия', space: 'helpdesk' },
          { id: '11', title: 'Эскалация багов', space: 'helpdesk' },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ pageId: '10' }] });

    const res = await listOnboardingPacks(memberViewer, { roleKey: 'support' });
    expect(res.canManage).toBe(false);
    expect(res.items[0]!.pages).toHaveLength(2);
    expect(res.items[0]!.completedCount).toBe(1);
    expect(res.items[0]!.percent).toBe(50);
  });

  it('submitArticleFeedback («Устарело») требует комментарий и уведомляет владельца статьи', async () => {
    await expect(
      submitArticleFeedback(33, { kind: 'outdated', comment: '   ' }, memberViewer),
    ).rejects.toMatchObject({ status: 400 });

    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '71' }] }) // INSERT feedback
      .mockResolvedValueOnce({ rows: [{ title: 'Настройка VPN', createdBy: '1', updatedBy: '2' }] });

    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: '71', pageId: '33', userId: '5', userName: 'Анна', kind: 'outdated',
        comment: 'Адрес шлюза поменялся', status: 'open', resolvedBy: null, resolvedByName: null,
        resolvedAt: null, createdAt: '2026-12-15T12:15:00.000Z',
      }],
    });

    const fb = await submitArticleFeedback(33, { kind: 'outdated', comment: 'Адрес шлюза поменялся' }, memberViewer);
    expect(fb.status).toBe('open');
    expect(fb.kind).toBe('outdated');
    expect(mocks.notifyMany).toHaveBeenCalledWith(
      1,
      [1, 2],
      'kb_article_outdated',
      expect.stringContaining('Адрес шлюза поменялся'),
      null,
      expect.anything(),
    );
  });

  it('resolveArticleFeedback проверяет право редактирования и закрывает замечание', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '71', pageId: '33' }] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{
          id: '71', pageId: '33', userId: '5', userName: 'Анна', kind: 'outdated',
          comment: 'Адрес шлюза поменялся', status: 'resolved', resolvedBy: '1', resolvedByName: 'Админ',
          resolvedAt: '2026-12-15T13:00:00.000Z', createdAt: '2026-12-15T12:15:00.000Z',
        }],
      });

    const resolved = await resolveArticleFeedback(71, adminViewer);
    expect(mocks.assertWikiEditable).toHaveBeenCalledWith(33, adminViewer);
    expect(resolved.status).toBe('resolved');
    expect(resolved.resolvedBy).toBe(1);
  });

  it('getKbFeedbackStats ранжирует статьи с открытыми «Устарело» и низкой полезностью', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [
        {
          pageId: '33', title: 'Старый гайд', space: 'wiki',
          helpfulCount: 1, outdatedCount: 4, openOutdatedCount: 2,
          lastOutdatedAt: '2026-12-15T12:15:00.000Z', lastOutdatedComment: 'Скриншоты старые',
        },
        {
          pageId: '44', title: 'Хороший гайд', space: 'wiki',
          helpfulCount: 9, outdatedCount: 1, openOutdatedCount: 0,
          lastOutdatedAt: '2026-12-10T10:00:00.000Z', lastOutdatedComment: 'Мелочь',
        },
      ],
    });

    const stats = await getKbFeedbackStats(memberViewer);
    expect(stats.items).toHaveLength(2);
    expect(stats.items[0]!.pageId).toBe(33);
    expect(stats.items[0]!.helpfulRatio).toBe(20);
    expect(stats.totals).toEqual({
      helpful: 10,
      outdated: 5,
      openOutdated: 2,
      pagesWithOpenOutdated: 1,
    });
  });
});
