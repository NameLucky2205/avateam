// Юнит-тесты интеграции GitLab (GitLab #581):
// коммит или MR со старым ключом TASK-n не находит, не комментирует и не меняет
// удалённую задачу или запись другого типа.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitRepo } from '../git/repos.js';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  accountId: vi.fn(async () => 1),
  addComment: vi.fn(async () => ({})),
  setStatus: vi.fn(async () => ({})),
  projectTaskKeys: vi.fn(async () => []),
  linkBranch: vi.fn(async () => ({ id: 1, created: true, notified: false })),
  linkCommit: vi.fn(async () => ({ id: 2, created: true, notified: false })),
  linkMr: vi.fn(async () => ({ id: 3, previous: null })),
  hasMrLink: vi.fn(async () => false),
  hasOtherOpenResolvingMrs: vi.fn(async () => false),
  isWorkFinished: vi.fn(async () => true),
  markLanded: vi.fn(async () => 0),
  markNotified: vi.fn(async () => undefined),
  recordPipeline: vi.fn(async () => ({ becameFailed: false })),
  notifyPipelineFailed: vi.fn(async () => undefined),
  catchUpLink: vi.fn(async () => undefined),
  deliveriesOf: vi.fn(async () => new Map()),
  deployedSince: vi.fn(async () => false),
  pushEventOf: vi.fn(async () => null),
  deploySchemeOfRecord: vi.fn(async () => null),
  arrivedBefore: vi.fn(async () => false),
  columnStageOfRecord: vi.fn(async () => null),
  isOutdated: vi.fn(async () => false),
  isStaleMrEvent: vi.fn(async () => false),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.poolQuery } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../records.js', () => ({ addComment: mocks.addComment, setStatus: mocks.setStatus }));
vi.mock('../dev/project-key.js', () => ({ projectTaskKeys: mocks.projectTaskKeys }));
vi.mock('../git/links.js', () => ({
  linkBranch: mocks.linkBranch,
  linkCommit: mocks.linkCommit,
  linkMr: mocks.linkMr,
  hasMrLink: mocks.hasMrLink,
  hasOtherOpenResolvingMrs: mocks.hasOtherOpenResolvingMrs,
  isWorkFinished: mocks.isWorkFinished,
  markLanded: mocks.markLanded,
  markNotified: mocks.markNotified,
}));
vi.mock('../git/pipelines.js', () => ({ recordPipeline: mocks.recordPipeline }));
vi.mock('../dev/dev-notifications.js', () => ({ notifyPipelineFailed: mocks.notifyPipelineFailed }));
vi.mock('../git/deployments.js', () => ({
  catchUpLink: mocks.catchUpLink,
  deliveriesOf: mocks.deliveriesOf,
  deployedSince: mocks.deployedSince,
  pushEventOf: mocks.pushEventOf,
}));
vi.mock('../dev/deploy-scheme.js', () => ({ deploySchemeOfRecord: mocks.deploySchemeOfRecord }));
vi.mock('../dev/status-by-code.js', () => ({
  arrivedBefore: mocks.arrivedBefore,
  columnStageOfRecord: mocks.columnStageOfRecord,
  isOutdated: mocks.isOutdated,
  isStaleMrEvent: mocks.isStaleMrEvent,
}));

const { handlePush, moveForward, resolveRef } = await import('./gitlab.js');
const { handleMergeRequest } = await import('./gitlab-mr.js');

const REPO: GitRepo = {
  id: 7,
  provider: 'gitlab',
  baseUrl: 'https://git.test.local',
  projectPath: 'team/app',
  externalId: 7,
  defaultBranch: 'main',
  title: 'app',
  isPrimary: true,
  hasSigningSecret: false,
  hasToken: false,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('resolveRef и moveForward (#581)', () => {
  it('resolveRef(TASK-n) фильтрует ot.key = task и r.deleted_at IS NULL', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [] });

    const id = await resolveRef({ raw: 'TASK-123', recordId: null, backlogId: 'TASK-123', resolving: true });
    expect(id).toBeNull();
    expect(mocks.poolQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mocks.poolQuery.mock.calls[0]!;
    expect(sql).toContain('JOIN object_types ot ON ot.id = r.object_type_id');
    expect(sql).toContain("ot.key = 'task'");
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(sql).toContain("r.data->>'_backlogId' = $2");
    expect(params).toEqual([1, 'TASK-123']);
  });

  it('resolveRef(#id) также фильтрует ot.key = task и r.deleted_at IS NULL', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [] });

    const id = await resolveRef({ raw: 'AVA-42', recordId: 42, backlogId: null, resolving: true });
    expect(id).toBeNull();
    const [sql, params] = mocks.poolQuery.mock.calls[0]!;
    expect(sql).toContain("ot.key = 'task'");
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(params).toEqual([42, 1]);
  });

  it('moveForward проверяет r.account_id и r.deleted_at IS NULL и не меняет статус удалённой записи', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [] });

    const moved = await moveForward(42, 'review', 5);
    expect(moved).toBeNull();
    const [sql, params] = mocks.poolQuery.mock.calls[0]!;
    expect(sql).toContain('r.account_id = $3');
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(params).toEqual([42, 'review', 1]);
    expect(mocks.setStatus).not.toHaveBeenCalled();
  });
});

describe('коммит и MR со старым ключом TASK-n на удалённой задаче (#581)', () => {
  it('handlePush: коммит «Fixes TASK-123» не комментирует, не связывает и не меняет статус удалённой задачи', async () => {
    mocks.poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("login = 'gitlab-bot'")) return { rows: [{ id: 99 }] };
      if (sql.includes("r.data->>'_backlogId'")) {
        expect(sql).toContain('r.deleted_at IS NULL');
        expect(sql).toContain("ot.key = 'task'");
        return { rows: [] };
      }
      return { rows: [] };
    });

    const res = await handlePush({
      object_kind: 'push',
      ref: 'refs/heads/main',
      after: 'a'.repeat(40),
      user_username: 'dev',
      project: { name: 'app', default_branch: 'main' },
      commits: [{ id: 'a'.repeat(40), message: 'Fixes TASK-123: чиним старую задачу' }],
    }, { repo: REPO, eventId: 10 });

    expect(res).toEqual({ touched: [], skipped: 1 });
    expect(mocks.linkCommit).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
    expect(mocks.setStatus).not.toHaveBeenCalled();
  });

  it('handleMergeRequest: MR «Fixes TASK-123» не комментирует, не связывает и не меняет статус удалённой задачи', async () => {
    mocks.poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("login = 'gitlab-bot'")) return { rows: [{ id: 99 }] };
      if (sql.includes("r.data->>'_backlogId'")) {
        expect(sql).toContain('r.deleted_at IS NULL');
        expect(sql).toContain("ot.key = 'task'");
        return { rows: [] };
      }
      return { rows: [] };
    });

    const res = await handleMergeRequest({
      object_kind: 'merge_request',
      user: { username: 'dev' },
      project: { name: 'app' },
      object_attributes: {
        iid: 15,
        title: 'Fixes TASK-123',
        source_branch: 'fix/legacy',
        target_branch: 'main',
        state: 'opened',
        action: 'open',
      },
    }, { repo: REPO, eventId: 11 });

    expect(res).toEqual({ touched: [], skipped: 1 });
    expect(mocks.linkMr).not.toHaveBeenCalled();
    expect(mocks.linkCommit).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
    expect(mocks.setStatus).not.toHaveBeenCalled();
  });

  it('handlePush: живая задача по TASK-123 по-прежнему находится, комментируется и переводится в review', async () => {
    mocks.poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("login = 'gitlab-bot'")) return { rows: [{ id: 99 }] };
      if (sql.includes("r.data->>'_backlogId'")) return { rows: [{ id: 501 }] };
      if (sql.includes('LEFT JOIN statuses cs')) {
        return {
          rows: [{
            cur_key: 'in_progress', cur_pos: 1, cur_active: true,
            want_key: 'review', want_pos: 2, want_active: true,
          }],
        };
      }
      return { rows: [] };
    });

    const res = await handlePush({
      object_kind: 'push',
      ref: 'refs/heads/main',
      after: 'b'.repeat(40),
      user_username: 'dev',
      project: { name: 'app', default_branch: 'main' },
      commits: [{ id: 'b'.repeat(40), message: 'Fixes TASK-123: живая задача' }],
    }, { repo: REPO, eventId: 12 });

    expect(res).toEqual({
      touched: [{ recordId: 501, ref: 'TASK-123', commented: true, statusTo: 'review' }],
      skipped: 0,
    });
    expect(mocks.addComment).toHaveBeenCalledTimes(1);
    expect(mocks.setStatus).toHaveBeenCalledWith(501, 'review', 99, { system: true });
  });
});
