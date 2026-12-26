// GitLab #91. Вызываем обработчики и настоящее правило обращений без PostgreSQL.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getRecord: vi.fn(),
  update: vi.fn(),
  assign: vi.fn(),
  comment: vi.fn(),
  moveRecord: vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../permissions.js', () => ({ can: async () => true }));
vi.mock('../records.js', () => ({
  getRecord: mocks.getRecord,
  assertMayChangeTask: vi.fn(),
  isRecordAuditor: async () => false,
  updateRecordWithoutResult: mocks.update,
  addAssignee: mocks.assign,
  addComment: mocks.comment,
}));
vi.mock('../dev/boards.js', () => ({ assertColumnAccess: vi.fn(), moveRecord: mocks.moveRecord }));
vi.mock('../assignee-validation.js', () => ({ assertAssignableUsers: vi.fn() }));
vi.mock('../dev/intake-merge.js', () => ({ mergeDuplicateIntakeRecord: vi.fn() }));
vi.mock('../integrations/gitlab-issue.js', () => ({ closeGitLabIssueForRecord: vi.fn() }));
vi.mock('../records-open-children.js', () => ({ setStatusClosingChildren: vi.fn() }));
vi.mock('../records/assignees.js', () => ({ assigneesOfMany: vi.fn() }));
vi.mock('../links.js', () => ({ addLink: vi.fn() }));
vi.mock('../mcp/link-tools.js', () => ({ assertLinkEndpointEditable: vi.fn() }));

import { acceptIntakeRecord } from '../dev/intake.js';
import { planningTools } from '../mcp/planning.js';
import { inboxTools } from '../mcp/inbox-tools.js';

const place = planningTools.find((tool) => tool.name === 'place_on_board')!.handler;
const triage = inboxTools.find((tool) => tool.name === 'triage_record')!.handler;
const actor: Viewer = { userId: 8, role: 'member', isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRecord.mockResolvedValue({ id: 501, objectTypeKey: 'ticket' });
  mocks.moveRecord.mockResolvedValue({ statusChanged: true });
  mocks.query.mockResolvedValue({ rows: [
    { typeKey: 'ticket', id: 7, name: 'Анна' },
    { typeKey: 'ticket', id: 8, name: 'Борис' },
  ] });
});

describe('Размещение обращения на доске (#91)', () => {
  it('разрешает перенос второму исполнителю', async () => {
    await place({ recordId: 501, columnId: 2, rank: 1 }, actor);
    expect(mocks.moveRecord).toHaveBeenCalledOnce();
  });

  it.each(['place_on_board', 'triage_record', 'acceptIntakeRecord'])(
    '%s отклоняет неназначенного сотрудника до записи изменений',
    async (operation) => {
      const other = { ...actor, userId: 9 };
      const input = { priority: 1, assigneeId: other.userId, reason: 'Перенос' } as const;
      const attempt = operation === 'place_on_board'
        ? place({ recordId: 501, columnId: 2, rank: 1 }, other)
        : operation === 'triage_record'
          ? triage({ recordId: 501, action: 'accept', boardId: 3, ...input }, other)
          : acceptIntakeRecord(501, { columnId: 2, ...input }, other);
      await expect(attempt).rejects.toMatchObject({ status: 403, message: expect.stringContaining('Анна, Борис') });
      expect(mocks.query).toHaveBeenCalledOnce();
      expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("ra.role = 'assignee'"), [501]);
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.assign).not.toHaveBeenCalled();
      expect(mocks.moveRecord).not.toHaveBeenCalled();
      expect(mocks.comment).not.toHaveBeenCalled();
    },
  );
});
