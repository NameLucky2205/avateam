// Порядок проверок отклонения и возврата без базы: видимость → право → поля, и только потом
// изменения (#381).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const m = vi.hoisted(() => ({
  triage: vi.fn(), query: vi.fn(), clientQuery: vi.fn(), settle: vi.fn(), setStatus: vi.fn(), update: vi.fn(),
  comment: vi.fn(), notify: vi.fn(), mayChange: vi.fn(), close: vi.fn(), reopen: vi.fn(),
}));
vi.mock('../db.js', () => ({
  pool: { query: m.query }, tx: async (fn: (c: unknown) => Promise<unknown>) => fn({ query: m.clientQuery }),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../helpdesk/rights.js', () => ({ assertMayHandleTicket: vi.fn() }));
vi.mock('../notifications.js', () => ({ notify: m.notify }));
vi.mock('../records.js', () => ({
  addComment: m.comment, assertMayChangeTask: m.mayChange, setStatusInTransaction: m.setStatus, updateRecordWithoutResult: m.update,
}));
vi.mock('../records-open-children.js', () => ({ settleOpenChildren: m.settle }));
vi.mock('../integrations/gitlab-issue.js', () => ({ closeGitLabIssueForRecord: m.close, reopenGitLabIssueForRecord: m.reopen }));
vi.mock('./intake-common.js', async () => ({
  MAX_INTAKE_REASON_LEN: 4000,
  assertCanTriageRecord: m.triage,
  httpError: (status: number, message: string) => Object.assign(new Error(message), { status }),
}));

import { rejectableIntakeIds, rejectIntakeRecord, restoreIntakeRecord } from './intake-reject.js';

const viewer: Viewer = { userId: 8, role: 'member', isStaff: true };
const refuse = (status: number): Error => Object.assign(new Error('нет'), { status });

beforeEach(() => {
  vi.resetAllMocks();
  m.triage.mockResolvedValue({ id: 5, statusKey: 'new' });
  m.query.mockResolvedValue({ rows: [{ title: 'Находка', authorId: 3, login: 'qa' }] });
  m.clientQuery.mockResolvedValue({ rowCount: 1, rows: [{ reason: 'Мало данных', gitlabClosed: true }] });
  m.close.mockResolvedValue({ synced: false, note: 'нет доступа' });
  m.reopen.mockResolvedValue({ synced: true, note: 'открыто' });
});

describe('отклонение в «Разборе»', () => {
  it.each([404, 403])('отказ %i важнее пустой причины, и ничего не меняется', async (status) => {
    m.triage.mockRejectedValue(refuse(status));
    await expect(rejectIntakeRecord(5, {}, viewer)).rejects.toMatchObject({ status });
    await expect(restoreIntakeRecord(5, viewer)).rejects.toMatchObject({ status });
    expect(m.clientQuery).not.toHaveBeenCalled();
  });

  it('без причины, с чужим ключом и со своей причиной словами — ошибка ввода', async () => {
    for (const body of [{}, { reasonKey: 'bogus' }, { reason: 'Просто так' }, { reasonKey: 'done', note: 'я'.repeat(4001) }]) {
      await expect(rejectIntakeRecord(5, body as never, viewer)).rejects.toMatchObject({ name: 'ZodError' });
    }
    expect(m.clientQuery).not.toHaveBeenCalled();
    expect(m.close).not.toHaveBeenCalled();
  });

  it('автор получает одно уведомление с причиной; сбой GitLab отклонению не мешает', async () => {
    const res = await rejectIntakeRecord(5, { reasonKey: 'done', note: 'в выпуске' }, viewer);
    expect(res).toMatchObject({ state: 'rejected', resolution: 'done', reason: 'Уже сделано: в выпуске', authorNotified: true, gitlabSync: { synced: false } });
    expect(m.notify).toHaveBeenCalledWith(1, 3, 'status', 'Вашу задачу отклонили: «Находка» — Уже сделано: в выпуске', 5, expect.anything());
    expect(m.setStatus.mock.calls[0]?.[4]).toMatchObject({ resolution: 'done', quietUserIds: [3] });
    expect(m.comment.mock.calls[0]?.[3]).toMatchObject({ quietUserIds: [3] });
  });

  it('отметка снята — автору ничего, GitLab не трогаем; прежний вид запроса понятен', async () => {
    const res = await rejectIntakeRecord(5, { reason: 'Мало данных', closeGitlab: false, notifyAuthor: false }, viewer);
    expect(res).toMatchObject({ reasonKey: 'no_data', authorNotified: false });
    expect(m.notify).not.toHaveBeenCalled();
    expect(m.close).not.toHaveBeenCalled();
  });

  it('служебной учётке GitLab не пишем', async () => {
    m.query.mockResolvedValue({ rows: [{ title: 'Находка', authorId: 3, login: 'gitlab-bot' }] });
    expect((await rejectIntakeRecord(5, { reasonKey: 'done' }, viewer)).authorNotified).toBe(false);
  });

  it('задачу уже отклонил другой — 409, и ни комментария, ни GitLab', async () => {
    m.clientQuery.mockResolvedValue({ rowCount: 0, rows: [] });
    await expect(rejectIntakeRecord(5, { reasonKey: 'done' }, viewer)).rejects.toMatchObject({ status: 409 });
    await expect(restoreIntakeRecord(5, viewer)).rejects.toMatchObject({ status: 409 });
    expect(m.comment).not.toHaveBeenCalled();
    expect(m.close).not.toHaveBeenCalled();
    expect(m.reopen).not.toHaveBeenCalled();
  });

  it('прогон: чужие и невидимые выпадают молча, сбой базы — нет', async () => {
    m.mayChange.mockImplementation(async (id: number) => { if (id === 2) throw refuse(403); if (id === 3) throw refuse(404); });
    expect(await rejectableIntakeIds([1, 2, 3, 4, 4], viewer)).toEqual([1, 4]);
    m.mayChange.mockRejectedValue(new Error('обрыв связи'));
    await expect(rejectableIntakeIds([1], viewer)).rejects.toThrow('обрыв связи');
  });
});
