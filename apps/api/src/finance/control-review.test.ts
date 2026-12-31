import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  currentAccountId: vi.fn(() => 1),
  recordReadScopeSql: vi.fn(() => 'AND r.author_id = $3'),
  withRecordActor: vi.fn(async (_actorId: number, fn: () => Promise<unknown>) => fn()),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query }, currentAccountId: mocks.currentAccountId }));
vi.mock('../records/scope.js', () => ({
  recordReadScopeSql: mocks.recordReadScopeSql,
  withRecordActor: mocks.withRecordActor,
}));

import { controlReviews, saveReview } from './control-review.js';

const viewer = { userId: 7, role: 'owner' as const, isStaff: true };
const findingId = 'a'.repeat(64);
const now = new Date('2026-12-27T10:00:00.000Z');

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe('control-review: привязка задачи после мягкого удаления прежней (#576)', () => {
  it('controlReviews исключает мягко удалённые задачи (deleted_at IS NULL) и возвращает hasTask: false', async () => {
    // В БД fin_control_reviews.task_id ссылался на удалённую задачу -> LEFT JOIN по live_task отдаёт taskId: null.
    mocks.query.mockResolvedValueOnce({
      rows: [{ id: findingId, status: 'in_progress', comment: 'Ждём акт', version: '2', updatedAt: now, taskId: null }],
    });

    const result = await controlReviews('2026-12', [findingId], viewer);
    const sql = String(mocks.query.mock.calls[0]![0]);
    expect(sql).toContain('t.deleted_at IS NULL');
    expect(sql).toContain("ot.key = 'task'");
    expect(result[findingId]).toEqual({
      status: 'in_progress',
      comment: 'Ждём акт',
      version: '2',
      updatedAt: now.toISOString(),
      hasTask: false,
      taskId: null,
    });
  });

  it('controlReviews сохраняет маскировку живой недоступной задачи (hasTask: true, taskId: null)', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{ id: findingId, status: 'in_progress', comment: '', version: '2', updatedAt: now, taskId: '55' }],
      })
      .mockResolvedValueOnce({ rows: [] }); // visibleTaskIds: у зрителя нет доступа к задаче #55

    const result = await controlReviews('2026-12', [findingId], viewer);
    expect(result[findingId]).toMatchObject({ hasTask: true, taskId: null });
  });

  it('saveReview разрешает привязать новую задачу взамен удалённой и не перезаписывает живую', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '99' }] }) // visibleTaskIds([99]) -> живая и видимая
      .mockResolvedValueOnce({
        rows: [{ id: findingId, status: 'in_progress', comment: 'Перепривязана', version: '3', updatedAt: now, taskId: '99' }],
      })
      .mockResolvedValueOnce({ rows: [{ id: '99' }] }); // visibleTaskIds для ответа

    const saved = await saveReview({
      month: '2026-12',
      id: findingId,
      status: 'in_progress',
      comment: 'Перепривязана',
      version: '2',
      taskId: 99,
    }, viewer);

    const updateSql = String(mocks.query.mock.calls[1]![0]);
    expect(updateSql).toContain('UPDATE fin_control_reviews');
    expect(updateSql).toContain('t.deleted_at IS NULL');
    expect(updateSql).toContain('OR NOT EXISTS');
    expect(updateSql).toContain('THEN task_id ELSE $7 END');
    expect(saved).toMatchObject({ hasTask: true, taskId: 99, version: '3' });
  });

  it('saveReview возвращает 409, если прежняя живая задача не удалена', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '99' }] }) // новая задача видима
      .mockResolvedValueOnce({ rows: [] }); // UPDATE не обновил строку (живая задача уже привязана)

    await expect(saveReview({
      month: '2026-12',
      id: findingId,
      status: 'in_progress',
      comment: 'Попытка подмены',
      version: '2',
      taskId: 99,
    }, viewer)).rejects.toMatchObject({ status: 409 });
  });
});
