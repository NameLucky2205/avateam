import { describe, expect, it, vi } from 'vitest';

vi.mock('../db.js', () => ({ pool: { query: vi.fn() } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../integrations/gitlab-issue.js', () => ({ syncGitLabIssue: vi.fn() }));
vi.mock('./boards.js', () => ({ moveRecord: vi.fn() }));
vi.mock('./intake-common.js', () => ({
  httpError: (status: number, message: string) => Object.assign(new Error(message), { status }),
}));

import { issueInputOf, syncProjectIssues, type ProjectIssueSyncDeps } from './project-issue-sync.js';
import { adoptRecordIntoProject, projectForRepo } from './project-repo.js';

const viewer = { userId: 7, isStaff: true } as never;
const issue = (iid: number, extra: Record<string, unknown> = {}) => ({ iid, title: `Задача ${iid}`, state: 'opened', ...extra });
const ok = (recordId: number, created: boolean) => ({
  outcome: created ? 'created' as const : 'updated' as const, recordId, created, statusTo: null, priority: null, duplicateOf: null,
});

function deps(over: Partial<ProjectIssueSyncDeps> = {}): ProjectIssueSyncDeps {
  return {
    listRepos: async () => [{ baseUrl: 'https://git.example', projectPath: 'Team/ERP' }],
    fetchIssues: async () => [issue(1), issue(2)],
    sync: vi.fn(async (input: { iid: number }) => ok(100 + input.iid, input.iid === 1)) as never,
    targetColumn: async () => ({ boardId: 5, columnId: 50 }),
    adopt: vi.fn(async () => ({ onBoard: false, foreign: false })),
    place: vi.fn(async () => undefined),
    ...over,
  };
}

describe('задачи GitLab → проект ERP', () => {
  it('открытые задачи заводятся в проект без уведомлений и ставятся на его доску', async () => {
    const d = deps();
    const r = await syncProjectIssues(9, viewer, d);
    expect(r).toMatchObject({ repos: ['Team/ERP'], total: 2, created: 1, updated: 1, placed: 2, boardId: 5, errors: [], sourceTag: 'project-sync-9' });
    expect(d.sync).toHaveBeenCalledWith(expect.objectContaining({ repoPath: 'team/erp', iid: 1, action: 'update' }),
      { projectId: 9, silent: true, sourceTag: 'project-sync-9' });
    expect(d.place).toHaveBeenCalledWith(101, 50, viewer);
  });
  it('задача, уже стоящая на доске или принадлежащая другому проекту, остаётся где была', async () => {
    const adopt = vi.fn().mockResolvedValueOnce({ onBoard: true, foreign: false }).mockResolvedValueOnce({ onBoard: false, foreign: true });
    const d = deps({ adopt });
    const r = await syncProjectIssues(9, viewer, d);
    expect(r.placed).toBe(0);
    expect(d.place).not.toHaveBeenCalled();
  });
  it('сбой на одной задаче не останавливает остальные', async () => {
    const sync = vi.fn().mockRejectedValueOnce(new Error('сломалось')).mockResolvedValueOnce(ok(102, true));
    const r = await syncProjectIssues(9, viewer, deps({ sync: sync as never }));
    expect(r.errors).toEqual([{ issue: 'Team/ERP#1', error: 'сломалось' }]);
    expect(r.created).toBe(1);
  });
  it('пропущенная защитой от петель задача на доску не ставится', async () => {
    const sync = vi.fn(async () => ({ outcome: 'ignored' as const, reason: 'loop_guard' as const, recordId: null, created: false, statusTo: null, priority: null, duplicateOf: null }));
    const d = deps({ sync: sync as never });
    const r = await syncProjectIssues(9, viewer, d);
    expect(r).toMatchObject({ skipped: 2, placed: 0 });
    expect(d.adopt).not.toHaveBeenCalled();
  });
  it('без привязанного репозитория — понятный отказ, а не пустой успех', async () => {
    await expect(syncProjectIssues(9, viewer, deps({ listRepos: async () => [] }))).rejects.toThrow('не привязан ни один репозиторий');
  });
  it('у проекта нет открытой доски — задачи заводятся, но никуда не ставятся', async () => {
    const d = deps({ targetColumn: async () => null });
    const r = await syncProjectIssues(9, viewer, d);
    expect(r).toMatchObject({ created: 1, placed: 0, boardId: null });
  });
  it('задача из ответа GitLab переводится во вход общей синхронизации', () => {
    expect(issueInputOf('team/erp', { id: 77, iid: 3, title: 'Т', labels: ['Баг'], web_url: 'u', due_date: '2026-12-31', author: { username: 'anton' } }))
      .toMatchObject({ repoPath: 'team/erp', iid: 3, issueId: 77, action: 'update', state: 'opened', labels: ['Баг'], authorUsername: 'anton', dueDate: '2026-12-31', webUrl: 'u' });
  });
});

describe('проект по репозиторию', () => {
  const db = (rows: unknown[]) => ({ query: vi.fn(async () => ({ rows })) }) as never;
  it('репозиторий привязан к одному проекту — он и возвращается; путь сравнивается без регистра и слэшей', async () => {
    const d = db([{ projectId: '12' }]);
    expect(await projectForRepo(1, '/Team/ERP/', d)).toBe(12);
    expect((d as { query: ReturnType<typeof vi.fn> }).query.mock.calls[0]![1]).toEqual([1, 'team/erp']);
  });
  it('привязан к нескольким проектам или ни к одному — не угадываем', async () => {
    expect(await projectForRepo(1, 'a/b', db([{ projectId: 1 }, { projectId: 2 }]))).toBeNull();
    expect(await projectForRepo(1, 'a/b', db([]))).toBeNull();
    expect(await projectForRepo(1, '', db([{ projectId: 1 }]))).toBeNull();
  });
  it('база без таблицы привязок не ломает приём задач', async () => {
    const d = { query: vi.fn(async () => { throw Object.assign(new Error('нет таблицы'), { code: '42P01' }); }) } as never;
    expect(await projectForRepo(1, 'a/b', d)).toBeNull();
  });
});

describe('adoptRecordIntoProject — задача без проекта уходит в проект репозитория', () => {
  it('ставит проект только задаче без проекта и говорит, изменилось ли что-то', async () => {
    const calls: Array<{ text: string; params?: unknown[] }> = [];
    const taken = { query: async (text: string, params?: unknown[]) => { calls.push({ text, params }); return { rows: [{ id: 5 }] }; } };
    expect(await adoptRecordIntoProject(1, 5, 12, taken)).toBe(true);
    expect(calls[0]!.text).toContain('project_id IS NULL');
    expect(calls[0]!.params).toEqual([1, 5, 12]);
    const foreign = { query: async () => ({ rows: [] }) };
    expect(await adoptRecordIntoProject(1, 5, 12, foreign)).toBe(false);
  });
  it('база без нужной колонки — молча ничего не делает', async () => {
    const broken = { query: async () => { throw Object.assign(new Error('x'), { code: '42703' }); } };
    expect(await adoptRecordIntoProject(1, 5, 12, broken)).toBe(false);
  });
});
