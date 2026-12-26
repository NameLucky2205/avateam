// Маршрутизация событий вебхука GitLab в git/dispatch.ts (GitLab #313).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getRepo: vi.fn(async () => ({ id: 7, projectPath: 'avateam/avateam' })),
  handlePush: vi.fn(async () => ({ kind: 'push' })),
  handleMergeRequest: vi.fn(async () => ({ kind: 'merge_request' })),
  handlePipeline: vi.fn(async () => ({ kind: 'pipeline' })),
  handleDeployment: vi.fn(async () => ({ kind: 'deployment' })),
  handleIssueEvent: vi.fn(async () => ({ outcome: 'created', recordId: 501 })),
}));

vi.mock('./repos.js', () => ({ getRepo: mocks.getRepo }));
vi.mock('../integrations/gitlab.js', () => ({ handlePush: mocks.handlePush }));
vi.mock('../integrations/gitlab-mr.js', () => ({
  handleMergeRequest: mocks.handleMergeRequest,
  handlePipeline: mocks.handlePipeline,
}));
vi.mock('../integrations/gitlab-deploy.js', () => ({
  handleDeployment: mocks.handleDeployment, replayEarlyDeployments: async () => undefined,
}));
vi.mock('../integrations/gitlab-issue.js', () => ({ handleIssueEvent: mocks.handleIssueEvent }));

const { handleGitEvent } = await import('./dispatch.js');

describe('handleGitEvent dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('маршрутизирует object_kind="issue" в handleIssueEvent и сохраняет остальные виды', async () => {
    const issueRes = await handleGitEvent({
      id: 1,
      repoId: 7,
      eventKind: 'issue',
      payload: { object_kind: 'issue', object_attributes: { iid: 313 } },
    });
    expect(issueRes).toEqual({ outcome: 'created', recordId: 501 });
    expect(mocks.handleIssueEvent).toHaveBeenCalledTimes(1);

    await handleGitEvent({ id: 2, repoId: 7, eventKind: 'push', payload: { object_kind: 'push' } });
    await handleGitEvent({ id: 3, repoId: 7, eventKind: 'merge_request', payload: { object_kind: 'merge_request' } });
    await handleGitEvent({ id: 4, repoId: 7, eventKind: 'pipeline', payload: { object_kind: 'pipeline' } });
    await handleGitEvent({ id: 5, repoId: 7, eventKind: 'deployment', payload: { object_kind: 'deployment' } });
    const ignored = await handleGitEvent({ id: 6, repoId: null, eventKind: 'note', payload: { object_kind: 'note' } });

    expect(mocks.handlePush).toHaveBeenCalledTimes(1);
    expect(mocks.handleMergeRequest).toHaveBeenCalledTimes(1);
    expect(mocks.handlePipeline).toHaveBeenCalledTimes(1);
    expect(mocks.handleDeployment).toHaveBeenCalledTimes(1);
    expect(ignored).toEqual({ ignored: 'note' });
  });
});
