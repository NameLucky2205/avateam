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
  wikiVisibleSql: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId, accountTimezone: vi.fn() }));
vi.mock('../helpdesk/knowledge-access.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../helpdesk/knowledge-access.js')>()),
  canReadHelpdeskKnowledge: mocks.canReadHelpdeskKnowledge,
}));
vi.mock('../notifications.js', () => ({
  notifyMany: mocks.notifyMany,
}));
vi.mock('../dev/wiki-access.js', () => ({
  assertWikiEditable: mocks.assertWikiEditable,
  assertWikiReadable: mocks.assertWikiReadable,
  assertWikiStaff: mocks.assertWikiStaff,
  wikiVisibleSql: mocks.wikiVisibleSql,
}));

import {
  acknowledgePage,
  assignOnboardingPack,
  createOnboardingPack,
  getKbFeedbackStats,
  getPageAcknowledgements,
  listOnboardingPacks,
  requestPageAcknowledgements,
  resolveArticleFeedback,
  submitArticleFeedback,
  updateOnboardingPack,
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
    mocks.wikiVisibleSql.mockReturnValue('TRUE');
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
      .mockResolvedValueOnce({
        rows: [{ title: 'Настройка VPN', createdBy: '1', createdByRole: 'admin', updatedBy: '2', updatedByRole: 'member' }],
      })
      .mockResolvedValueOnce({ rows: [{ userId: '1' }, { userId: '2' }] }); // filterReadablePageRecipients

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

  it('#593: getKbFeedbackStats считает totals по всем видимым статьям до LIMIT, а не по срезу первых 40 строк', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [
        {
          pageId: '33', title: 'Старый гайд', space: 'wiki',
          helpfulCount: 1, outdatedCount: 4, openOutdatedCount: 2,
          lastOutdatedAt: '2026-12-15T12:15:00.000Z', lastOutdatedComment: 'Скриншоты старые',
          totalHelpful: 120, totalOutdated: 35, totalOpenOutdated: 14, totalPagesWithOpenOutdated: 9, totalPages: 60,
        },
        {
          pageId: '44', title: 'Хороший гайд', space: 'wiki',
          helpfulCount: 9, outdatedCount: 1, openOutdatedCount: 0,
          lastOutdatedAt: '2026-12-10T10:00:00.000Z', lastOutdatedComment: 'Мелочь',
          totalHelpful: 120, totalOutdated: 35, totalOpenOutdated: 14, totalPagesWithOpenOutdated: 9, totalPages: 60,
        },
      ],
    });

    const stats = await getKbFeedbackStats(memberViewer, { space: 'all', limit: 40 });
    const sql = String(mocks.query.mock.calls[0]?.[0] ?? '');
    expect(sql).toContain('SUM(v.helpful_count) OVER ()');
    expect(sql).toContain('COUNT(*) OVER ()');
    expect(stats.items).toHaveLength(2);
    expect(stats.totalPages).toBe(60);
    expect(stats.totals).toEqual({
      helpful: 120,
      outdated: 35,
      openOutdated: 14,
      pagesWithOpenOutdated: 9,
    });
  });

  it('#592: submitArticleFeedback («Устарело») уведомляет назначенного владельца owner_id с проверкой активности и аккаунта', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '88' }] }) // INSERT feedback
      .mockResolvedValueOnce({
        rows: [{
          title: 'Инструкция по VPN',
          ownerId: '10',
          ownerRole: 'member',
          createdBy: '1',
          createdByRole: 'admin',
          updatedBy: '2',
          updatedByRole: 'member',
        }],
      })
      .mockResolvedValueOnce({ rows: [{ userId: '10' }, { userId: '1' }, { userId: '2' }] }); // filterReadablePageRecipients
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: '88', pageId: '33', userId: '5', userName: 'Анна', kind: 'outdated',
        comment: 'Сменился порт', status: 'open', resolvedBy: null, resolvedByName: null,
        resolvedAt: null, createdAt: '2026-12-15T12:15:00.000Z',
      }],
    });

    await submitArticleFeedback(33, { kind: 'outdated', comment: 'Сменился порт' }, memberViewer);

    const ownerSql = String(mocks.txQuery.mock.calls[1]?.[0] ?? '');
    expect(ownerSql).toContain('ou.id = p.owner_id');
    expect(ownerSql).toContain('ou.role AS "ownerRole"');
    expect(ownerSql).toContain('ou.account_id = p.account_id');
    expect(ownerSql).toContain("ou.status = 'active'");
    expect(ownerSql).toContain('ou.is_staff = true');
    expect(mocks.notifyMany).toHaveBeenCalledWith(
      1,
      [10, 1, 2],
      'kb_article_outdated',
      expect.stringContaining('Сменился порт'),
      null,
      expect.anything(),
    );
  });

  it('requestPageAcknowledgements отклоняет не-сотрудников (is_staff = false) в режимах new_revision и add', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: '5' }] }); // пользователь 99 не-staff отфильтрован SQL

    await expect(
      requestPageAcknowledgements(33, { userIds: [5, 99], mode: 'add' }, adminViewer),
    ).rejects.toMatchObject({ status: 400 });

    const userCheckSql = String(mocks.query.mock.calls[0]?.[0] ?? '');
    expect(userCheckSql).toContain("status = 'active'");
    expect(userCheckSql).toContain('is_staff = true');
    expect(mocks.tx).not.toHaveBeenCalled();
    expect(mocks.notifyMany).not.toHaveBeenCalled();
  });

  it('submitArticleFeedback («Устарело») отфильтровывает получателей с отозванным доступом к странице', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '91' }] }) // INSERT feedback
      .mockResolvedValueOnce({
        rows: [{
          title: 'Секретный регламент',
          ownerId: '10',
          ownerRole: 'member',
          createdBy: '1',
          createdByRole: 'admin',
          updatedBy: '2',
          updatedByRole: 'member',
        }],
      })
      // Доступ к странице сохранился только у администратора (1); у 10 и 2 доступ отозван
      .mockResolvedValueOnce({ rows: [{ userId: '1' }] });
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: '91', pageId: '33', userId: '5', userName: 'Анна', kind: 'outdated',
        comment: 'Ключи ротированы', status: 'open', resolvedBy: null, resolvedByName: null,
        resolvedAt: null, createdAt: '2026-12-15T12:15:00.000Z',
      }],
    });

    await submitArticleFeedback(33, { kind: 'outdated', comment: 'Ключи ротированы' }, memberViewer);

    const visibilitySql = String(mocks.txQuery.mock.calls[2]?.[0] ?? '');
    const visibilityParams = mocks.txQuery.mock.calls[2]?.[1] as unknown[];
    expect(visibilitySql).toContain('helpdesk.knowledge.access');
    expect(visibilityParams).toEqual([1, 33, 10, 1, 2]);
    expect(mocks.wikiVisibleSql).toHaveBeenCalledWith('p.id', '$1', { userId: 10, role: 'member' });
    expect(mocks.wikiVisibleSql).toHaveBeenCalledWith('p.id', '$1', { userId: 1, role: 'admin' });
    expect(mocks.wikiVisibleSql).toHaveBeenCalledWith('p.id', '$1', { userId: 2, role: 'member' });
    expect(mocks.notifyMany).toHaveBeenCalledWith(
      1,
      [1],
      'kb_article_outdated',
      expect.stringContaining('Секретный регламент'),
      null,
      expect.anything(),
    );
  });

  it('submitArticleFeedback («Устарело») не вызывает notifyMany, если у всех кандидатов отозван доступ', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '92' }] })
      .mockResolvedValueOnce({
        rows: [{
          title: 'Приватная статья',
          ownerId: '10',
          ownerRole: 'member',
          createdBy: '2',
          createdByRole: 'admin',
          updatedBy: null,
          updatedByRole: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [] });
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: '92', pageId: '33', userId: '5', userName: 'Анна', kind: 'outdated',
        comment: 'Устаревшая схема', status: 'open', resolvedBy: null, resolvedByName: null,
        resolvedAt: null, createdAt: '2026-12-15T12:15:00.000Z',
      }],
    });

    await submitArticleFeedback(33, { kind: 'outdated', comment: 'Устаревшая схема' }, memberViewer);
    expect(mocks.notifyMany).not.toHaveBeenCalled();
  });

  it('#591: updateOnboardingPack сохраняет архивные и скрытые от редактора статьи на сервере без раскрытия клиенту', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({
        rows: [{ id: '4', roleKey: 'dev', title: 'Старый заголовок', pageIds: [10, 20, 30, 11] }],
      }) // SELECT ... FOR UPDATE
      .mockResolvedValueOnce({ rows: [{ id: '11' }, { id: '12' }] }) // assertReadablePagesInAccount([11, 12])
      .mockResolvedValueOnce({
        rows: [
          { id: '10', visible: true },  // видимая, снята пользователем
          { id: '20', visible: false }, // архивная — сохранить
          { id: '30', visible: false }, // скрытая приватным проектом — сохранить
          { id: '11', visible: true },  // видимая, оставлена
        ],
      }) // visibility check for existingIds
      .mockResolvedValueOnce({ rowCount: 1 }); // UPDATE

    // listOnboardingPacks после сохранения отдаёт только видимые активные [11, 12]
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          id: '4', roleKey: 'dev', title: 'Новое название', pageIds: [11, 20, 30, 12],
          createdBy: '1', createdByName: 'Админ', updatedAt: '2026-12-16T10:00:00.000Z',
        }],
      })
      .mockResolvedValueOnce({
        rows: [
          { id: '11', title: 'Статья 11', space: 'wiki' },
          { id: '12', title: 'Статья 12', space: 'wiki' },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });

    const updated = await updateOnboardingPack(
      4,
      { title: 'Новое название', pageIds: [11, 12] },
      adminViewer,
    );

    const updateParams = mocks.txQuery.mock.calls[3]?.[1] as unknown[];
    // 10 удалена пользователем, 20 и 30 сохранены на сервере, 12 добавлена.
    expect(JSON.parse(String(updateParams[4]))).toEqual([11, 20, 30, 12]);
    // В ответе клиенту скрытые и архивные статьи не раскрываются.
    expect(updated.pageIds).toEqual([11, 12]);
    expect(updated.pages.map((p) => p.id)).toEqual([11, 12]);
  });

  it('#590: новый запрос другим сотрудникам не скрывает прежних получателей и не сбрасывает myPending / myAcknowledgedAt / прогресс набора', async () => {
    const rev1 = {
      id: '10', pageId: '33', revisionVersion: 1, requestedBy: '1',
      requestedByName: 'Админ', requestedAt: '2026-12-14T10:00:00.000Z', note: 'Первая рассылка',
    };
    const rev2 = {
      id: '12', pageId: '33', revisionVersion: 2, requestedBy: '1',
      requestedByName: 'Админ', requestedAt: '2026-12-15T10:00:00.000Z', note: 'Новичку Вере',
    };
    const receipts = [
      { requestId: '12', userId: '7', userName: 'Вера', acknowledgedAt: null },
      { requestId: '10', userId: '5', userName: 'Анна', acknowledgedAt: '2026-12-14T12:00:00.000Z' },
      { requestId: '10', userId: '6', userName: 'Борис', acknowledgedAt: null },
    ];

    // Для Анны (userId=5, ознакомилась с ред. 1): myAcknowledgedAt сохраняется, все 3 получателя видны.
    mocks.query
      .mockResolvedValueOnce({ rows: [rev2, rev1] })
      .mockResolvedValueOnce({ rows: receipts });
    const annaSummary = await getPageAcknowledgements(33, memberViewer);
    expect(annaSummary.myPending).toBe(false);
    expect(annaSummary.myAcknowledgedAt).toBe('2026-12-14T12:00:00.000Z');
    expect(annaSummary.totalCount).toBe(3);
    expect(annaSummary.acknowledgedCount).toBe(1);
    expect(annaSummary.pendingCount).toBe(2);
    expect(annaSummary.activeReceipts?.map((r) => r.userId).sort((a, b) => a - b)).toEqual([5, 6, 7]);
    expect(annaSummary.history).toHaveLength(1);

    // Для Бориса (userId=6, ожидает по ред. 1): myPending остаётся true и указывает на requestId=10.
    mocks.query
      .mockResolvedValueOnce({ rows: [rev2, rev1] })
      .mockResolvedValueOnce({ rows: receipts });
    const borisSummary = await getPageAcknowledgements(33, { userId: 6, role: 'member', isStaff: true });
    expect(borisSummary.myPending).toBe(true);
    expect(borisSummary.myPendingRequestId).toBe(10);
    expect(borisSummary.myPendingRevision).toBe(1);
    expect(borisSummary.myPendingNote).toBe('Первая рассылка');

    // listOnboardingPacks проверяет последнюю квитанцию именно текущего пользователя, а не последний запрос по статье.
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          id: '4', roleKey: 'dev', title: 'Старт', pageIds: [33],
          createdBy: '1', createdByName: 'Админ', updatedAt: '2026-12-15T10:00:00.000Z',
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: '33', title: 'Регламент', space: 'wiki' }] })
      .mockResolvedValueOnce({ rows: [{ pageId: '33' }] });
    await listOnboardingPacks(memberViewer);
    const ackSql = String(mocks.query.mock.calls[mocks.query.mock.calls.length - 1]?.[0] ?? '');
    expect(ackSql).toContain('WITH user_latest AS');
    expect(ackSql).toContain('AND rc.user_id = $3');
  });

  it('#590: mode="add" и assignOnboardingPack добавляют новых сотрудников в текущую редакцию без сброса прежних', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ title: 'Старт', pageIds: [33, 999] }] }) // SELECT pack
      .mockResolvedValueOnce({ rows: [{ id: '33' }] }) // filterReadablePagesInAccount (999 архивна/скрыта и пропускается)
      .mockResolvedValueOnce({ rows: [{ id: '5' }, { id: '7' }] }) // assertUsersInAccount (assignOnboardingPack)
      .mockResolvedValueOnce({ rows: [{ id: '5' }, { id: '7' }] }) // assertUsersInAccount (requestPageAcknowledgements)
      .mockResolvedValueOnce({
        rows: [{
          id: '10', pageId: '33', revisionVersion: 1, requestedBy: '1',
          requestedByName: 'Админ', requestedAt: '2026-12-14T10:00:00.000Z', note: 'Первая рассылка',
        }],
      })
      .mockResolvedValueOnce({
        rows: [
          { requestId: '10', userId: '5', userName: 'Анна', acknowledgedAt: '2026-12-14T12:00:00.000Z' },
          { requestId: '10', userId: '7', userName: 'Вера', acknowledgedAt: null },
        ],
      });

    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // advisory lock
      .mockResolvedValueOnce({ rows: [{ title: 'Регламент' }] })
      .mockResolvedValueOnce({ rows: [{ id: '10', revisionVersion: 1 }] }) // existing latest request
      .mockResolvedValueOnce({ rows: [{ userId: '7' }] }); // INSERT ON CONFLICT DO NOTHING RETURNING (5 уже есть, 7 новая)

    const assigned = await assignOnboardingPack(4, { userIds: [5, 7] }, adminViewer);
    expect(assigned).toEqual({ packId: 4, assignedPages: 1 });
    // Новую запись в kb_ack_requests не создавали, уведомили только новую сотрудницу 7.
    expect(mocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO kb_ack_requests'))).toBe(false);
    expect(mocks.notifyMany).toHaveBeenCalledWith(
      1,
      [7],
      'kb_ack_requested',
      expect.stringContaining('ред. 1'),
      null,
      expect.anything(),
    );
  });

  it('#590: acknowledgePage без requestId приоритизирует ожидающую квитанцию пользователя из ранней редакции', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '10' }] }) // SELECT prioritizing pending receipt for user
      .mockResolvedValueOnce({ rowCount: 1 }); // upsert receipt on request 10

    mocks.query
      .mockResolvedValueOnce({
        rows: [
          { id: '12', pageId: '33', revisionVersion: 2, requestedBy: '1', requestedByName: 'Админ', requestedAt: '2026-12-15T10:00:00.000Z', note: '' },
          { id: '10', pageId: '33', revisionVersion: 1, requestedBy: '1', requestedByName: 'Админ', requestedAt: '2026-12-14T10:00:00.000Z', note: '' },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          { requestId: '12', userId: '7', userName: 'Вера', acknowledgedAt: null },
          { requestId: '10', userId: '6', userName: 'Борис', acknowledgedAt: '2026-12-16T09:00:00.000Z' },
        ],
      });

    const summary = await acknowledgePage(33, { userId: 6, role: 'member', isStaff: true });
    const findSql = String(mocks.txQuery.mock.calls[0]?.[0] ?? '');
    expect(findSql).toContain('rc.user_id IS NOT NULL AND rc.acknowledged_at IS NULL');
    expect(mocks.txQuery.mock.calls[1]?.[1]).toEqual([1, 10, 6]);
    expect(summary.myPending).toBe(false);
    expect(summary.myAcknowledgedAt).toBe('2026-12-16T09:00:00.000Z');
  });
});
