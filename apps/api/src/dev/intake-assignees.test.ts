import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CAN_BE_ASSIGNEE_SQL } from '../assignee-validation.js';
import { acceptIntakeRecord } from './intake.js';
import { assignNextDutyUser } from './intake-duty.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(), txQuery: vi.fn(), update: vi.fn(), add: vi.fn(), comment: vi.fn(),
}));
vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: (run: (db: { query: typeof mocks.txQuery }) => unknown) => run({ query: mocks.txQuery }),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 7 }));
vi.mock('../records.js', () => ({
  updateRecordWithoutResult: mocks.update, addAssignee: mocks.add, addComment: mocks.comment,
}));
vi.mock('../records/assignees.js', () => ({}));
vi.mock('../records-open-children.js', () => ({}));
vi.mock('../helpdesk/rights.js', () => ({}));
vi.mock('../integrations/gitlab-issue.js', () => ({}));
vi.mock('./boards.js', () => ({}));
vi.mock('./project-access.js', () => ({}));
vi.mock('./intake-merge.js', () => ({}));
vi.mock('./intake-common.js', () => ({ assertCanTriageRecord: vi.fn(), MAX_INTAKE_REASON_LEN: 4000 }));

beforeEach(() => vi.resetAllMocks());

describe('Назначение исполнителей во входящих (#22)', () => {
  it('проверяет исполнителя до записи приоритета и области даже при прямом запросе', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 8, status: 'active', canBeAssignee: false }] });
    await expect(acceptIntakeRecord(41, { priority: 1, area: 'CRM', assigneeId: 8 },
      { userId: 3, role: 'member', isStaff: true })).rejects.toMatchObject({ status: 400 });
    expect(mocks.query).toHaveBeenCalledOnce();
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('FROM users'), [7, [8]]);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.comment).not.toHaveBeenCalled();
  });

  function duty(project: number[], common: number[]) {
    mocks.txQuery.mockResolvedValueOnce({ rows: [
      { projectId: 9, userIds: project, cursorIndex: 1 },
      { projectId: 0, userIds: common, cursorIndex: 1 },
    ] }).mockImplementationOnce(async (sql: string, [, ids]: [number, number[]]) => {
      expect(sql).toContain(CAN_BE_ASSIGNEE_SQL);
      expect(sql).toContain("status = 'active'");
      return { rows: ids.filter((id) => id !== 8).map((id) => ({ id })) };
    });
  }

  it('переходит к общей очереди, если в проектной только служебная учётка', async () => {
    duty([8], [5, 8, 6, 7]);
    await expect(assignNextDutyUser(7, 41, 9)).resolves.toBe(6);
    expect(mocks.txQuery).toHaveBeenNthCalledWith(3, expect.stringContaining('UPDATE dev_intake_duty'), [7, 0, 3]);
    expect(mocks.txQuery).toHaveBeenNthCalledWith(4, expect.stringContaining('INSERT INTO record_assignees'), [41, 6]);
  });

  it('сначала обходит проектный список по кругу, сохраняя исходные позиции', async () => {
    duty([4, 8], [5, 6]);
    await expect(assignNextDutyUser(7, 41, 9)).resolves.toBe(4);
    expect(mocks.txQuery).toHaveBeenNthCalledWith(3, expect.stringContaining('UPDATE dev_intake_duty'), [7, 9, 1]);
  });

  it('без доступных дежурных не сдвигает курсоры и никого не назначает', async () => {
    duty([8], [8]);
    await expect(assignNextDutyUser(7, 41, 9)).resolves.toBeNull();
    expect(mocks.txQuery).toHaveBeenCalledTimes(2);
  });
});
