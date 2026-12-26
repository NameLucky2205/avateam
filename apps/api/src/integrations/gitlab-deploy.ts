// Выкладка из GitLab CI → стадия задачи (GitLab #165).
//
// Событие deployment шлёт задание с environment — у нас это «выкладка» в
// .gitlab-ci.yml (environment production). Задачи выкладки получают бейдж
// «prod · время · хеш» и строку в ленте; не прошла (задание упало, а
// remote-deploy.sh откатил прод из снапшота) — пометка, статус не меняется.
//
// У проекта со схемой выкладки (GitLab #383) лента называет этап его именем, а
// правило «На проверке — когда выложено на этап» двигает законченную задачу. Когда на
// последнем этапе весь код задачи, лента говорит, что есть основание для «Готово»
// (dev/release-state.ts, GitLab #384), — закрывает человек.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { log } from '../logger.js';
import { addComment } from '../records.js';
import { earlyDeployments, recordDeployment } from '../git/deployments.js';
import { buildGitUrl } from '../git/urls.js';
import { isWorkFinished } from '../git/links.js';
import { deploySchemesOfRecords } from '../dev/deploy-scheme.js';
import { releaseStates } from '../dev/release-state.js';
import { reviewOnDeploy, stageBranches, stageIndexByEnvironment } from '../dev/deploy-scheme-rules.js';
import { productsOfProjects } from '../dev/products.js';
import { notifyProductSubscribers } from '../dev/product-versions-actions.js';
import { readSchemesByProject } from '../dev/product-versions-shared.js';
import { safeVersionLabel } from '../dev/product-versions-rules.js';
import { notifyTicketsOnProdDeployment } from '../helpdesk/dev-feedback.js';
import { STATUS_AFTER_FIX, esc, integrationActor, moveForward, type GitEventContext, type GitlabPushEvent } from './gitlab.js';

const deployLg = log('git');

export interface GitlabDeploymentEvent {
  object_kind: 'deployment';
  status?: string;
  status_changed_at?: string;
  deployment_id?: number;
  deployable_id?: number;
  environment?: string;
  environment_tier?: string;
  sha?: string;
  short_sha?: string;
  ref?: string;
  commit_url?: string;
  commit_title?: string;
  user?: { username?: string; email?: string };
}

/** Полный хеш выкладки: поле sha, иначе хвост commit_url. */
export function deploymentSha(ev: GitlabDeploymentEvent): string | null {
  const direct = (ev.sha ?? '').toLowerCase();
  if (/^[0-9a-f]{40}$/.test(direct)) return direct;
  const tail = (ev.commit_url ?? '').split(/[?#]/)[0]!.split('/').pop()?.toLowerCase() ?? '';
  if (/^[0-9a-f]{7,40}$/.test(tail)) return tail;
  const short = (ev.short_sha ?? '').toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(short) ? short : null;
}

const fmtTime = (iso: string | undefined): string => {
  const d = iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso) : new Date();
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};

export async function handleDeployment(ev: GitlabDeploymentEvent, ctx: GitEventContext): Promise<unknown> {
  const sha = deploymentSha(ev);
  if (!ctx.repo || !sha || !Number.isSafeInteger(ev.deployment_id) || !ev.status || !ev.environment) {
    return { ignored: 'deployment' };
  }
  const outcome = await recordDeployment(ctx.repo.id, {
    id: ev.deployment_id!, environment: ev.environment, tier: ev.environment_tier ?? '', status: ev.status, sha,
    ref: ev.ref ?? '', jobId: Number.isSafeInteger(ev.deployable_id) ? ev.deployable_id! : null,
    statusChangedAt: ev.status_changed_at ?? null,
  }, ctx.eventId);
  if (!outcome.final) return { deployment: ev.deployment_id, status: ev.status, records: [] };
  if (outcome.status === 'success' && outcome.deploymentId != null) {
    try {
      const acc = await accountId();
      const { rows: projRows } = await pool.query<{ project_id: string }>(
        'SELECT project_id FROM project_repos WHERE account_id = $1 AND repo_id = $2',
        [acc, ctx.repo.id],
      );
      const repoProjectIds = projRows.map((r) => Number(r.project_id));
      const products = await productsOfProjects(repoProjectIds);
      const productIds = [...new Set(products.values())];
      if (productIds.length) {
        // Уведомляем только для стандартных стадий (прод/тест) или этапов из схемы выкладки —
        // временные review-окружения не рассылают внутренние имена наружу (GitLab #393).
        const schemes = await readSchemesByProject(acc, [...repoProjectIds, ...productIds]);
        let stageLabel: string | null = outcome.stage === 'prod'
          ? 'прод'
          : outcome.stage === 'test'
            ? 'тест'
            : null;
        if (!stageLabel) {
          for (const s of schemes.values()) {
            const idx = stageIndexByEnvironment(s, ctx.repo.id, ev.environment);
            if (idx >= 0) {
              const st = s.stages[idx]!;
              stageLabel = st.kind === 'prod' ? 'прод' : st.kind === 'preprod' ? 'предпрод' : st.kind === 'test' ? 'тест' : st.name;
              break;
            }
          }
        }
        if (stageLabel) {
          // Атомарная отметка предотвращает дубли уведомлений при повторах вебхука и replayEarlyDeployments.
          const claimed = await pool.query<{ id: string }>(
            `UPDATE git_deployments
                SET subscribers_notified_at = now()
              WHERE id = $1 AND account_id = $2 AND subscribers_notified_at IS NULL
             RETURNING id`,
            [outcome.deploymentId, acc],
          );
          if ((claimed.rowCount ?? 0) > 0) {
            const version = safeVersionLabel(ev.ref, sha);
            const { rows: titles } = await pool.query<{ id: string; title: string }>(
              'SELECT id, title FROM records WHERE account_id = $1 AND id = ANY($2::bigint[]) AND deleted_at IS NULL',
              [acc, productIds],
            );
            for (const p of titles) {
              const pid = Number(p.id);
              // Проверяем видимость проектов этого репозитория, входящих в продукт,
              // чтобы выкладка из закрытого подпроекта не утекала подписчикам продукта.
              const scopedProjects = repoProjectIds.filter((rp) => products.get(rp) === pid);
              await notifyProductSubscribers(
                acc,
                pid,
                `Новая сборка «${p.title}» ${version} выложена на ${stageLabel}`,
                null,
                undefined,
                scopedProjects.length ? scopedProjects : repoProjectIds,
              );
            }
          }
        }
      }
    } catch (err) {
      deployLg.warn({ err, repoId: ctx.repo.id, deploymentId: ev.deployment_id }, 'не удалось уведомить подписчиков продукта о выкладке');
    }
  }
  if (!outcome.records.length) return { deployment: ev.deployment_id, status: ev.status, records: [] };

  // Выкладка — событие конвейера, а не чья-то правка: подписывает бот интеграции.
  const actor = await integrationActor();
  const url = buildGitUrl(ctx.repo, 'commit', sha);
  const shaLink = `<a href="${esc(url)}"><code>${esc(sha.slice(0, 10))}</code></a>`;
  const success = outcome.status === 'success';
  const schemes = await deploySchemesOfRecords(outcome.fresh);
  const releases = success ? await releaseStates(outcome.fresh, schemes) : new Map<number, never>();
  for (const recordId of outcome.fresh) {
    const scheme = schemes.get(recordId);
    const index = scheme ? stageIndexByEnvironment(scheme, ctx.repo.id, ev.environment) : -1;
    // Лента общая, а продукт бывает закрыт от команды проекта: этапы его схемы в ней не
    // называем (GitLab #386). Кому продукт виден, видит этапы в карточке.
    const own = scheme?.productId === null;
    const stage = (own ? scheme.stages[index]?.name : null) ?? outcome.stage;
    const finished = success && index >= 0 && await isWorkFinished(recordId);
    const last = own && success && index >= 0 && index === scheme!.stages.length - 1 && releases.get(recordId)?.ready === true;
    const html = success
      ? `<p><strong>Выложено на ${esc(stage)}</strong> — ${shaLink} · ${esc(fmtTime(ev.status_changed_at))}`
        + ` · окружение <code>${esc(ev.environment)}</code>${last ? ' · последний этап: если всё работает, задачу можно закрыть' : ''}</p>`
      : `<p><strong>Выкладка на ${esc(stage)} не прошла</strong> — ${shaLink} · ${esc(fmtTime(ev.status_changed_at))}.`
        + ' На окружении осталась прежняя версия (при сбое после копирования её возвращает автооткат).</p>';
    await addComment(recordId, html, actor, {
      html, system: true, idempotencyKey: `git-deployment:${ctx.repo.id}:${ev.deployment_id}:${ev.status}`,
    });
    if (finished && reviewOnDeploy(scheme!, ctx.repo.id, ev.environment)) {
      await moveForward(recordId, STATUS_AFTER_FIX, actor, { eventId: ctx.eventId, carries: { branches: stageBranches(scheme!) } });
    }
    if (success && index >= 0 && scheme?.stages[index]?.kind === 'prod') {
      try {
        await notifyTicketsOnProdDeployment(await accountId(), [recordId], ev.ref, sha, actor);
      } catch (err) {
        deployLg.warn({ err, recordId, deploymentId: ev.deployment_id }, 'не удалось уведомить обращения о выкладке этапа prod');
      }
    }
  }
  return { deployment: ev.deployment_id, status: ev.status, stage: outcome.stage, records: outcome.records };
}

/**
 * Push приехал позже выкладки, которая его выложила (повтор после сбоя, порядок
 * доставки): прогоняем ту выкладку ещё раз. Строка в ленте не задвоится — у неё ключ.
 */
export async function replayEarlyDeployments(ev: GitlabPushEvent, ctx: GitEventContext): Promise<void> {
  const ref = ev.ref ?? '';
  if (!ctx.repo || !ref.startsWith('refs/heads/')) return;
  const shas = [ev.after ?? '', ...(ev.commits ?? []).map((c) => c.id)].filter((s) => /^[0-9a-f]{40}$/i.test(s) && !/^0+$/.test(s));
  if (!shas.length) return;
  for (const early of await earlyDeployments(ctx.repo.id, ref.slice('refs/heads/'.length), shas)) {
    await handleDeployment(early.payload as GitlabDeploymentEvent, { repo: ctx.repo, eventId: early.eventId });
  }
}
