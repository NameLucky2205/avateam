import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  notifyMany: vi.fn(),
  runWithPermissionRole: vi.fn(),
  recordReadScopeSql: vi.fn(),
  readReleases: vi.fn(),
  forecastReleases: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../notifications.js', () => ({ notifyMany: mocks.notifyMany }));
vi.mock('../permission-context.js', () => ({ runWithPermissionRole: mocks.runWithPermissionRole }));
vi.mock('../records/scope.js', () => ({ recordReadScopeSql: mocks.recordReadScopeSql }));
vi.mock('./product-releases.js', () => ({ readReleases: mocks.readReleases }));
vi.mock('./release-forecast.js', () => ({ forecastReleases: mocks.forecastReleases }));

import {
  evaluateReleaseRisk,
  formatDecisionNeededMessage,
  formatPipelineFailedMessage,
  formatReleaseAtRiskMessage,
  formatTaskReturnedMessage,
  notifyPipelineFailed,
  sweepReleasesAtRiskForAccount,
} from './dev-notifications.js';

describe('dev-notifications formatters & risk evaluation (#431)', () => {
  it('форматирует сообщения по всем 4 новым событиям', () => {
    expect(formatTaskReturnedMessage('Платёжный шлюз', 'В работе', 'no_tests', 'Нет unit-тестов'))
      .toBe('Вернули в работу: «Платёжный шлюз» → В работе — Нет тестов: Нет unit-тестов');
    expect(formatDecisionNeededMessage('Выкладка 0.14')).toBe('Ждёт вашей проверки и решения: «Выкладка 0.14»');
    expect(formatPipelineFailedMessage(46189, 'feat/x', 'API токены'))
      .toBe('Упала сборка #46189 по задаче «API токены» (feat/x)');
    expect(formatReleaseAtRiskMessage('Релиз 0.14', '2026-12-10', 'overdue'))
      .toContain('срок 2026-12-10 прошёл');
    expect(formatReleaseAtRiskMessage('Релиз 0.14', '2026-12-20', 'forecast_late', '2026-12-28'))
      .toContain('прогноз 2026-12-28 позже срока 2026-12-20');
  });

  it('evaluateReleaseRisk определяет просрочку и поздний прогноз p85', () => {
    expect(evaluateReleaseRisk({ endsOn: '2026-12-10', remainingTasks: 2, p85: null, today: '2026-12-15' }))
      .toEqual({ atRisk: true, reason: 'overdue' });
    expect(evaluateReleaseRisk({ endsOn: '2026-12-20', remainingTasks: 3, p85: '2026-12-25', today: '2026-12-15' }))
      .toEqual({ atRisk: true, reason: 'forecast_late' });
    expect(evaluateReleaseRisk({ endsOn: '2026-12-20', remainingTasks: 3, p85: '2026-12-19', today: '2026-12-15' }))
      .toEqual({ atRisk: false, reason: null });
    expect(evaluateReleaseRisk({ endsOn: '2026-12-10', remainingTasks: 0, p85: '2026-12-25', today: '2026-12-15' }))
      .toEqual({ atRisk: false, reason: null });
  });
});

describe('notifyPipelineFailed (#431)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.runWithPermissionRole.mockImplementation(async (_uid: number, fn: () => Promise<unknown>) => fn());
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.notifyMany.mockResolvedValue(undefined);
  });

  it('уведомляет только исполнителей с доступом к привязанной открытой задаче', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{ recordId: 101, title: 'Очередь писем', assigneeIds: [7, 8] }],
      })
      .mockResolvedValueOnce({
        rows: [
          { userId: 7, role: 'member', isStaff: true },
          { userId: 8, role: 'member', isStaff: true },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ id: 101 }] }) // user 7 видит задачу
      .mockResolvedValueOnce({ rows: [] });           // user 8 не видит задачу

    const count = await notifyPipelineFailed({
      repoId: 5,
      pipelineId: 9001,
      ref: 'feat/mail',
      sha: 'ABCDEF1234',
      mrIid: 42,
    });

    expect(count).toBe(1);
    expect(mocks.notifyMany).toHaveBeenCalledExactlyOnceWith(
      1,
      [7],
      'pipeline_failed',
      'Упала сборка #9001 по задаче «Очередь писем» (feat/mail)',
      101,
    );
  });

  it('не роняет вебхук при ошибке запроса', async () => {
    mocks.query.mockRejectedValueOnce(new Error('db down'));
    await expect(notifyPipelineFailed({
      repoId: 5,
      pipelineId: 9002,
      ref: 'main',
      sha: 'deadbeef',
      mrIid: null,
    })).resolves.toBe(0);
    expect(mocks.notifyMany).not.toHaveBeenCalled();
  });
});

describe('sweepReleasesAtRiskForAccount (#431)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.notifyMany.mockResolvedValue(undefined);
  });

  it('шлёт release_at_risk владельцу продукта и не дублирует за 24 часа', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{ productId: 62459, userId: 3, role: 'owner', isStaff: true }],
      })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // релиз 1 ещё не уведомляли
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] }); // релиз 2 уже уведомляли

    mocks.readReleases.mockResolvedValue([
      { id: 10, boardId: 200, name: 'v0.14', version: '0.14.0', endsOn: '2026-12-20', closedAt: null, productId: 62459, productName: 'Team ERP', total: 5, closed: 1, percent: 20, projects: [] },
      { id: 11, boardId: 201, name: 'v0.13', version: null, endsOn: '2026-12-10', closedAt: null, productId: 62459, productName: 'Team ERP', total: 2, closed: 0, percent: 0, projects: [] },
    ]);
    mocks.forecastReleases.mockResolvedValue(new Map([
      [10, { p50: '2026-12-22', p85: '2026-12-28', historyWeeks: 8, minWeeks: 4 }],
      [11, { p50: null, p85: null, historyWeeks: 2, minWeeks: 4 }],
    ]));

    const sent = await sweepReleasesAtRiskForAccount(1, new Date('2026-12-15T10:00:00Z'));

    expect(sent).toBe(1);
    expect(mocks.notifyMany).toHaveBeenCalledExactlyOnceWith(
      1,
      [3],
      'release_at_risk',
      expect.stringContaining('Релиз «v0.14 (0.14.0)» под угрозой'),
      62459,
    );
  });
});
