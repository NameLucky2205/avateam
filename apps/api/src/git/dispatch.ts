// Обработчик события из журнала (git/events.ts): по виду события — к своему
// разбору. Неизвестное — в журнал как «пропущено», без ошибки: GitLab шлёт и
// то, что нам не нужно (job, tag push), и это не сбой.
import type { StoredEvent } from './events.js';
import { getRepo } from './repos.js';
import { handlePush, type GitEventContext, type GitlabPushEvent } from '../integrations/gitlab.js';
import {
  handleMergeRequest, handlePipeline, type GitlabMrEvent, type GitlabPipelineEvent,
} from '../integrations/gitlab-mr.js';
import { handleDeployment, replayEarlyDeployments, type GitlabDeploymentEvent } from '../integrations/gitlab-deploy.js';
import { handleIssueEvent, type GitlabIssueEvent } from '../integrations/gitlab-issue.js';
import { syncRepoDocsOnGitEvent } from '../dev/repo-docs.js';

function repoUrlForEvent(
  ctx: GitEventContext,
  project?: { web_url?: string },
): string | null {
  if (project?.web_url?.trim()) return project.web_url.trim();
  if (ctx.repo?.baseUrl && ctx.repo?.projectPath) {
    return `${ctx.repo.baseUrl.replace(/\/+$/, '')}/${ctx.repo.projectPath.replace(/^\/+/, '')}`;
  }
  return null;
}

export async function handleGitEvent(ev: StoredEvent): Promise<unknown> {
  const kind = (ev.payload as { object_kind?: unknown }).object_kind;
  const ctx: GitEventContext = { repo: ev.repoId != null ? await getRepo(ev.repoId) : null, eventId: ev.id };
  if (kind === 'push') {
    const push = ev.payload as unknown as GitlabPushEvent;
    const result = await handlePush(push, ctx);
    await replayEarlyDeployments(push, ctx);
    const branch = typeof push.ref === 'string' && push.ref.startsWith('refs/heads/')
      ? push.ref.slice('refs/heads/'.length)
      : '';
    const repoUrl = branch ? repoUrlForEvent(ctx, push.project) : null;
    if (repoUrl && branch) {
      await syncRepoDocsOnGitEvent({ repoUrl, branch, commitSha: push.after ?? null }).catch(() => undefined);
    }
    return result;
  }
  if (kind === 'merge_request') {
    const mr = ev.payload as unknown as GitlabMrEvent;
    const result = await handleMergeRequest(mr, ctx);
    const attrs = mr.object_attributes;
    const merged = attrs?.state === 'merged' || attrs?.action === 'merge';
    const branch = merged ? (attrs?.target_branch ?? '').trim() : '';
    const repoUrl = branch ? repoUrlForEvent(ctx, mr.project) : null;
    if (repoUrl && branch) {
      await syncRepoDocsOnGitEvent({ repoUrl, branch }).catch(() => undefined);
    }
    return result;
  }
  if (kind === 'pipeline') return handlePipeline(ev.payload as unknown as GitlabPipelineEvent, ctx);
  if (kind === 'deployment') return handleDeployment(ev.payload as unknown as GitlabDeploymentEvent, ctx);
  if (kind === 'issue') return handleIssueEvent(ev.payload as unknown as GitlabIssueEvent, ctx);
  return { ignored: String(kind ?? '') };
}
