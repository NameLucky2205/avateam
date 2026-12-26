// Merge request полного цикла и пайплайны GitLab → задача (GitLab #164, #355).
//
// MR:
//   - закрывающие слова (Fixes/Closes/Закрывает…) или ключ в ветке задачи →
//     двигают статус по таблице правил доски (boards.git_mr_rules), без неё — по
//     схеме выкладки проекта (GitLab #383), без схемы — по умолчанию
//     (черновик → «В работе», открыт/влит → «На проверке»);
//   - ссылочные слова (ref/refs/см./ссылка) и простые упоминания без
//     закрывающего слова → связывают MR и пишут в ленту, но статус не трогают;
//   - при слиянии закрывающего MR задача ждёт остальных открытых закрывающих MR;
//   - строго вперёд («Назад — только руками»); закрытый MR без слияния статус не трогает.
// В ленту — только смена состояния MR, правки MR (update) не шумят.
//
// Пайплайн статус не меняет: это флаг на карточке (git/pipelines.ts).
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { parseMrRefs } from './gitlab-refs.js';
import { projectTaskKeys } from '../dev/project-key.js';
import {
  normalizeGitMrRules, resolveMrStatus, type GitMrRule,
} from './gitlab-mr-rules.js';
import {
  STATUS_AFTER_FIX, STATUS_IN_PROGRESS, actorOf, esc, moveForward, resolveRef,
  type ApplyResult, type GitEventContext, type GitlabCommit,
} from './gitlab.js';
import { addComment } from '../records.js';
import { hasMrLink, hasOtherOpenResolvingMrs, isWorkFinished, linkCommit, linkMr, markNotified, type MrState } from '../git/links.js';
import { recordPipeline } from '../git/pipelines.js';
import { notifyPipelineFailed } from '../dev/dev-notifications.js';
import { buildGitUrl } from '../git/urls.js';
import { catchUpLink, deliveriesOf, deployedSince, pushEventOf } from '../git/deployments.js';
import { deploySchemeOfRecord } from '../dev/deploy-scheme.js';
import { mrStatusByScheme, reviewOnDeploy, stageBranches, stageIndexByBranch, type DeployScheme } from '../dev/deploy-scheme-rules.js';
import { isStaleMrEvent, type CodeFact } from '../dev/status-by-code.js';

export interface GitlabMrEvent {
  object_kind: 'merge_request';
  user?: { username?: string; email?: string; name?: string };
  project?: { name?: string; web_url?: string; default_branch?: string };
  object_attributes?: {
    iid?: number;
    title?: string;
    description?: string;
    state?: string;
    action?: string;
    draft?: boolean;
    work_in_progress?: boolean;
    url?: string;
    source_branch?: string;
    target_branch?: string;
    updated_at?: string;
    merge_commit_sha?: string | null;
    last_commit?: GitlabCommit;
  };
}

export interface GitlabPipelineEvent {
  object_kind: 'pipeline';
  object_attributes?: {
    id?: number;
    ref?: string;
    sha?: string;
    status?: string;
    source?: string;
    created_at?: string;
    finished_at?: string | null;
  };
  merge_request?: { iid?: number } | null;
}

type MrAttrs = NonNullable<GitlabMrEvent['object_attributes']>;

/** Состояние MR из события: черновик отдельно от открытого. */
export function mrStateOf(mr: MrAttrs): MrState {
  if (mr.state === 'merged' || mr.action === 'merge') return 'merged';
  if (mr.state === 'closed' || mr.action === 'close') return 'closed';
  return mr.draft || mr.work_in_progress ? 'draft' : 'opened';
}

/** Куда двигать задачу по состоянию MR, целевой ветке и правилам доски; null — не двигать. */
export function statusForMr(
  state: MrState,
  targetBranch?: string | null,
  rules?: readonly GitMrRule[] | null,
): string | null {
  return resolveMrStatus(state, targetBranch, rules);
}

const HEADLINE: Record<MrState, string> = {
  draft: 'Черновик merge request',
  opened: 'Открыт merge request — на проверку',
  merged: 'Merge request влит',
  closed: 'Merge request закрыт без слияния',
};

function mrComment(
  mr: MrAttrs,
  state: MrState,
  projectName: string,
  who: string,
  url: string | null,
  note?: string | null,
): string {
  const sha = (mr.merge_commit_sha || mr.last_commit?.id || '').slice(0, 10);
  return [
    `<p><strong>${HEADLINE[state]}</strong> — ${esc(projectName)}, MR !${esc(mr.iid)}</p>`,
    `<p>${esc(mr.title ?? '')}</p>`,
    state !== 'closed' && mr.description ? `<p>${esc(mr.description).slice(0, 1500).replace(/\n/g, '<br>')}</p>` : '',
    `<p>${sha ? `<code>${esc(sha)}</code> · ` : ''}ветка <code>${esc(mr.source_branch ?? '')}</code> → <code>${esc(mr.target_branch ?? '')}</code>`
      + `${who ? ` · ${esc(who)}` : ''}${url ? ` · <a href="${esc(url)}">открыть MR</a>` : ''}</p>`,
    note ? `<p><em>${esc(note)}</em></p>` : '',
  ].filter(Boolean).join('');
}

/** Настроенная таблица правил MR доски задачи; null — использовать правила по умолчанию. */
async function boardGitMrRulesOf(recordId: number): Promise<GitMrRule[] | null> {
  const acc = await accountId();
  const r = await pool.query<{ git_mr_rules: unknown }>(
    `SELECT b.git_mr_rules
       FROM record_locations l
       JOIN boards b ON b.id = l.board_id
      WHERE l.account_id = $1 AND l.record_id = $2
        AND b.account_id = $1 AND b.archived_at IS NULL
        AND b.git_mr_rules IS NOT NULL
      ORDER BY l.is_primary DESC, (b.closed_at IS NULL) DESC, l.board_id ASC
      LIMIT 1`,
    [acc, recordId],
  );
  if (!r.rows.length) return null;
  return normalizeGitMrRules(r.rows[0]!.git_mr_rules);
}

/** Выпуск (ветка этапа → следующая) везёт уже сделанную работу, обычный MR — саму работу. */
function factOf(mr: MrAttrs, ctx: GitEventContext, scheme: DeployScheme): CodeFact {
  const isRelease = stageIndexByBranch(scheme, ctx.repo!.id, mr.source_branch) >= 0;
  return {
    eventId: ctx.eventId, at: mr.updated_at ?? null,
    ...(isRelease ? { carries: { branches: stageBranches(scheme) } } : {}),
  };
}

/**
 * Событие о слиянии пришло позже выкладки, с которой оно уехало: отметить этап по журналу
 * и, если проект ждёт «На проверке» от выкладки, двинуть задачу. Обычно выкладка
 * позже слияния, и до этой функции дело не доходит (deployedSince).
 */
async function catchUpMerged(
  recordId: number, resolving: boolean, sha: string, actor: number, ctx: GitEventContext, scheme: DeployScheme,
): Promise<string | null> {
  await catchUpLink(recordId, ctx.repo!.id, sha);
  if (!resolving || scheme.reviewOn !== 'deployed') return null;
  const there = (await deliveriesOf([recordId])).get(recordId) ?? [];
  const onStage = there.some((d) => d.deployedAt && d.repo === ctx.repo!.projectPath && reviewOnDeploy(scheme, ctx.repo!.id, d.environment));
  if (!onStage || !(await isWorkFinished(recordId))) return null;
  return moveForward(recordId, STATUS_AFTER_FIX, actor, { eventId: ctx.eventId, carries: { branches: stageBranches(scheme) } });
}

export async function handleMergeRequest(ev: GitlabMrEvent, ctx: GitEventContext): Promise<ApplyResult> {
  const out: ApplyResult = { touched: [], skipped: 0 };
  const mr = ev.object_attributes;
  if (!mr || !Number.isSafeInteger(mr.iid)) return out;
  const state = mrStateOf(mr);
  const project = ev.project?.name ?? 'GitLab';
  const actor = await actorOf(ev.user?.username, ev.user?.email);
  const refs = parseMrRefs({
    title: mr.title,
    description: mr.description,
    source_branch: mr.source_branch,
  }, await projectTaskKeys());
  const mergeSha = (mr.merge_commit_sha || '').toLowerCase();
  const headSha = (mr.last_commit?.id || '').toLowerCase() || null;
  const toDefault = !!ctx.repo?.defaultBranch && mr.target_branch === ctx.repo.defaultBranch;
  const url = ctx.repo ? buildGitUrl(ctx.repo, 'mr', String(mr.iid)) : (mr.url ?? null);
  // Попадание в основную ветку — самое раннее из двух событий: push коммита
  // слияния мог прийти раньше самого MR-события, и тогда выкладка, граница
  // которой — этот push, иначе не увидела бы задачу.
  let landedEventId: number | null = null;
  if (state === 'merged' && toDefault && ctx.eventId != null) {
    const pushId = /^[0-9a-f]{40}$/.test(mergeSha) ? await pushEventOf(ctx.repo!.id, ctx.repo!.defaultBranch!, mergeSha) : null;
    landedEventId = pushId != null ? Math.min(pushId, ctx.eventId) : ctx.eventId;
  }

  let staleEvent: boolean | null = null;
  let late: boolean | null = null;
  for (const ref of refs) {
    const recordId = await resolveRef(ref);
    if (!recordId) { out.skipped++; continue; }
    let previous: MrState | null = null;
    const ownScheme = ctx.repo ? await deploySchemeOfRecord(recordId) : null;
    // Запоздавшее событие («открыт» после «влит») не должно вернуть MR в прежнее состояние.
    if (ownScheme && staleEvent == null) staleEvent = await isStaleMrEvent(ctx.repo!.id, mr.iid!, ctx.eventId, mr.state ?? state, mr.updated_at);
    if (ownScheme && staleEvent && await hasMrLink(recordId, ctx.repo!.id, mr.iid!)) {
      out.touched.push({ recordId, ref: ref.raw, commented: false, statusTo: null });
      continue;
    }
    if (ctx.repo) {
      const link = await linkMr({
        recordId, repoId: ctx.repo.id, iid: mr.iid!, title: mr.title ?? '', state,
        targetBranch: mr.target_branch ?? null,
        headSha: state === 'merged' && /^[0-9a-f]{40}$/.test(mergeSha) ? mergeSha : headSha,
        author: ev.user?.username ?? null, createdBy: actor,
        landedEventId,
        resolving: ref.resolving,
      });
      previous = link.previous;
      // Коммит слияния придёт ещё и push-ем — пусть молчит: о нём уже сказано здесь.
      if (state === 'merged' && /^[0-9a-f]{7,40}$/.test(mergeSha)) {
        const c = await linkCommit({
          recordId, repoId: ctx.repo.id, sha: mergeSha, title: `MR !${mr.iid} ${mr.title ?? ''}`.trim(),
          author: ev.user?.username ?? null, createdBy: actor, source: 'webhook',
        });
        await markNotified(c.id);
      }
    }
    if (previous === state) { out.touched.push({ recordId, ref: ref.raw, commented: false, statusTo: null }); continue; }

    let want: string | null = null;
    let waitNote: string | null = null;
    if (ref.resolving) {
      const boardRules = await boardGitMrRulesOf(recordId);
      // Таблица доски настроена руками и точнее — она главнее схемы проекта.
      const scheme = boardRules == null ? ownScheme : null;
      const candidate = scheme
        ? mrStatusByScheme(scheme, ctx.repo!.id, state, mr.target_branch)
        : statusForMr(state, mr.target_branch, boardRules);
      // Влит мимо веток схемы: до «На проверке» ещё не дошло, ждать остальных MR незачем.
      const waits = !scheme || candidate !== STATUS_IN_PROGRESS;
      if (state === 'merged' && candidate != null && waits && ctx.repo && (await hasOtherOpenResolvingMrs(recordId, ctx.repo.id, mr.iid!))) {
        waitNote = 'Статус не переведён: ожидает слияния остальных открытых закрывающих MR по задаче.';
      } else {
        want = candidate;
      }
    }

    const html = mrComment(mr, state, project, ev.user?.username ?? '', url, waitNote);
    await addComment(recordId, html, actor, { html, system: true });
    let statusTo = want ? await moveForward(recordId, want, actor, ownScheme ? factOf(mr, ctx, ownScheme) : null) : null;
    if (ownScheme && state === 'merged') {
      const sha = mergeSha || headSha;
      late ??= sha != null && await deployedSince(ctx.repo!.id, await pushEventOf(ctx.repo!.id, mr.target_branch ?? '', sha) ?? ctx.eventId);
      if (late) statusTo = await catchUpMerged(recordId, ref.resolving, sha!, actor, ctx, ownScheme) ?? statusTo;
    }
    out.touched.push({ recordId, ref: ref.raw, commented: true, statusTo });
  }
  return out;
}

/** Пайплайн — в журнал пайплайнов; задачи увидят его по своим коммитам и MR. */
export async function handlePipeline(ev: GitlabPipelineEvent, ctx: GitEventContext): Promise<unknown> {
  const p = ev.object_attributes;
  if (!ctx.repo || !p || !Number.isSafeInteger(p.id) || !p.sha || !p.status) return { ignored: 'pipeline' };
  const mrIid = Number.isSafeInteger(ev.merge_request?.iid) ? ev.merge_request!.iid! : null;
  const { becameFailed } = await recordPipeline(ctx.repo.id, {
    id: p.id!, ref: p.ref ?? '', sha: p.sha, status: p.status, source: p.source ?? '',
    mrIid,
    startedAt: p.created_at ?? null, finishedAt: p.finished_at ?? null,
  }, ctx.eventId);
  if (becameFailed) {
    await notifyPipelineFailed({
      repoId: ctx.repo.id,
      pipelineId: p.id!,
      ref: p.ref ?? '',
      sha: p.sha,
      mrIid,
    });
  }
  return { pipeline: p.id, status: p.status };
}
