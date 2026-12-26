// Чтение экрана «Страница версии» (GitLab #393, Figma 456:4687).
// Задачи «Что изменилось», оценки с ссылками на задачи в «Разборе» и репозитории
// отфильтрованы правами смотрящего.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { buildGitUrl } from '../git/urls.js';
import { runWithActorPermissions } from '../permission-context.js';
import { visibleDataSql } from '../permissions.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { withRollbacks } from './code-path-rules.js';
import { stageBranches, type DeployScheme } from './deploy-scheme-rules.js';
import { httpError } from './intake-common.js';
import { labelsOf } from './intake-authors.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { readScopeForRecords } from './project-access.js';
import { projectsOfProduct } from './products.js';
import { readReleaseList, type ReleaseListItem } from './release-list.js';
import { readReleaseTasks } from './release-tasks.js';
import { visibleProjectTitles } from './visible-projects.js';
import {
  buildVersionTimeline,
  classifyChangeItem,
  envBadgeLabel,
  formatVersionKey,
  parseVersionKey,
  safeBranchLabel,
  summarizeRatings,
  type VersionEnvKind,
  type VersionKey,
  type VersionRatingValue,
} from './product-versions-rules.js';
import {
  assertStaff,
  classifyDeploy,
  matchReleaseForDeploy,
  readDeploymentsForRepos,
  readProductRepos,
  readSchemesByProject,
  readUserSubscriptions,
  readVisibleProducts,
  type EnrichedDeploy,
} from './product-versions-shared.js';
import type {
  VersionChangeItem,
  VersionCommentItem,
  VersionOtherItem,
  VersionPageData,
  VersionRatingItem,
} from './product-versions-types.js';

async function readMrIidsByTasks(acc: number, taskIds: readonly number[]): Promise<Map<number, number[]>> {
  const out = new Map<number, number[]>();
  if (!taskIds.length) return out;
  const { rows } = await pool.query<{ record_id: string; ref: string }>(
    `SELECT record_id, ref FROM git_links
      WHERE account_id = $1 AND record_id = ANY($2::bigint[]) AND kind = 'mr'`,
    [acc, [...new Set(taskIds)]],
  );
  for (const r of rows) {
    if (!/^\d+$/.test(r.ref)) continue;
    const id = Number(r.record_id);
    const list = out.get(id) ?? [];
    const iid = Number(r.ref);
    if (!list.includes(iid)) list.push(iid);
    out.set(id, list);
  }
  return out;
}

async function readDeployChangeTasks(
  acc: number,
  viewer: Viewer,
  deploymentId: number,
): Promise<{ added: VersionChangeItem[]; fixed: VersionChangeItem[]; mrCount: number }> {
  const { rows: delivered } = await pool.query<{ record_id: string }>(
    `SELECT DISTINCT record_id FROM git_record_deliveries
      WHERE account_id = $1 AND deployment_id = $2`,
    [acc, deploymentId],
  );
  const ids = delivered.map((r) => Number(r.record_id));
  if (!ids.length) return { added: [], fixed: [], mrCount: 0 };

  const params: unknown[] = [acc, ids];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, ids));
  const { rows } = await pool.query<{
    id: string; title: string; status_key: string | null; status_name: string | null;
    closed: boolean; labels: unknown; found_in: string | null;
  }>(
    `SELECT r.id, r.title, s.key AS status_key, s.name AS status_name,
            NOT ${RECORD_OPEN_SQL} AS closed,
            r.data->'_gitlabIssue'->'labels' AS labels,
            ${visibleDataSql(viewer.role, 'r.object_type_id', 'foundInRelease', "NULLIF(btrim(COALESCE(r.data->>'foundInRelease', '')), '')")} AS found_in
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL} ${scope}
      ORDER BY r.id DESC`,
    params,
  );
  const shownIds = rows.map((r) => Number(r.id));
  const [keys, mrMap] = await Promise.all([
    projectKeysOfRecords(shownIds, acc),
    readMrIidsByTasks(acc, shownIds),
  ]);
  const keyOf = taskKeyFormatter(keys);
  const added: VersionChangeItem[] = [];
  const fixed: VersionChangeItem[] = [];
  const uniqueMrs = new Set<number>();
  for (const r of rows) {
    const id = Number(r.id);
    const mrIids = mrMap.get(id) ?? [];
    for (const iid of mrIids) uniqueMrs.add(iid);
    const item: VersionChangeItem = {
      id,
      key: keyOf(id),
      title: r.title,
      statusKey: r.status_key,
      statusName: r.status_name,
      closed: r.closed,
      waitingCheck: !r.closed && r.status_key === 'review',
      mrIids,
    };
    if (classifyChangeItem({ foundIn: r.found_in, labels: labelsOf(r.labels) }) === 'fixed') fixed.push(item);
    else added.push(item);
  }
  return { added, fixed, mrCount: uniqueMrs.size };
}

async function readVersionRatingsAndComments(
  acc: number,
  viewer: Viewer,
  productId: number,
  versionKey: VersionKey,
): Promise<{ ratings: VersionPageData['ratings']; comments: VersionCommentItem[] }> {
  const [ratingRows, commentRows] = await Promise.all([
    pool.query<{
      id: string; user_id: string; user_name: string; user_kind: string; rating: VersionRatingValue;
      comment: string | null; task_id: string | null; created_at: Date; updated_at: Date;
    }>(
      `SELECT vr.id, vr.user_id, ${displayNameSql('u')} AS user_name, u.kind AS user_kind,
              vr.rating, vr.comment, vr.task_id, vr.created_at, vr.updated_at
         FROM dev_version_ratings vr
         JOIN users u ON u.id = vr.user_id AND u.account_id = vr.account_id
        WHERE vr.account_id = $1 AND vr.product_id = $2 AND vr.version_key = $3
        ORDER BY vr.updated_at DESC, vr.id DESC`,
      [acc, productId, versionKey],
    ),
    pool.query<{
      id: string; author_id: string | null; author_name: string | null; body: string; created_at: Date;
    }>(
      `SELECT vc.id, vc.author_id, ${displayNameSql('u')} AS author_name, vc.body, vc.created_at
         FROM dev_version_comments vc
         LEFT JOIN users u ON u.id = vc.author_id AND u.account_id = vc.account_id
        WHERE vc.account_id = $1 AND vc.product_id = $2 AND vc.version_key = $3
        ORDER BY vc.created_at DESC, vc.id DESC
        LIMIT 200`,
      [acc, productId, versionKey],
    ),
  ]);

  const taskIds = ratingRows.rows.flatMap((r) => (r.task_id ? [Number(r.task_id)] : []));
  const visibleTasks = new Set<number>();
  let keyOf: (id: number) => string = (id) => `AVA-${id}`;
  if (taskIds.length) {
    const params: unknown[] = [acc, taskIds];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, taskIds));
    const { rows: allowed } = await pool.query<{ id: string }>(
      `SELECT r.id FROM records r WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
      params,
    );
    for (const a of allowed) visibleTasks.add(Number(a.id));
    if (visibleTasks.size) {
      const keys = await projectKeysOfRecords([...visibleTasks], acc);
      keyOf = taskKeyFormatter(keys);
    }
  }

  const items: VersionRatingItem[] = ratingRows.rows.map((r) => {
    const tid = r.task_id ? Number(r.task_id) : null;
    const visibleTid = tid != null && visibleTasks.has(tid) ? tid : null;
    return {
      id: Number(r.id),
      userId: Number(r.user_id),
      userName: r.user_name || 'Сотрудник',
      isAgent: r.user_kind === 'agent',
      rating: r.rating,
      comment: r.comment,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
      taskId: visibleTid,
      taskKey: visibleTid == null ? null : keyOf(visibleTid),
    };
  });

  const summary = summarizeRatings(items);
  const myRating = items.find((i) => i.userId === viewer.userId) ?? null;
  const comments: VersionCommentItem[] = [...commentRows.rows].reverse().map((c) => ({
    id: Number(c.id),
    authorId: c.author_id == null ? null : Number(c.author_id),
    authorName: c.author_name || 'Сотрудник',
    body: c.body,
    createdAt: new Date(c.created_at).toISOString(),
  }));

  return { ratings: { summary, myRating, items }, comments };
}

/** Страница версии продукта (GitLab #393, Figma 456:4687). null — продукт или версия не видны. */
export async function readVersionPage(
  viewer: Viewer,
  productId: number,
  rawVersionKey: string,
  now: Date = new Date(),
): Promise<VersionPageData | null> {
  assertStaff(viewer);
  const parsed = parseVersionKey(rawVersionKey);
  if (!parsed) throw httpError(400, 'Некорректный идентификатор версии');

  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const product = (await readVisibleProducts(acc, viewer, productId))[0];
    if (!product) return null;

    const familyIds = await projectsOfProduct(product.id);
    const [visibleTitles, schemes, releaseList, subscribedSet] = await Promise.all([
      visibleProjectTitles(viewer, familyIds),
      readSchemesByProject(acc, familyIds),
      readReleaseList(viewer, product.id),
      readUserSubscriptions(acc, viewer.userId, [product.id]),
    ]);
    const visibleMembers = new Set(visibleTitles.keys());
    const memberMap = new Map([[product.id, familyIds]]);
    const { reposByProduct, repoById } = await readProductRepos(acc, memberMap, visibleMembers);
    const prodScheme = [product.id, ...familyIds.filter((id) => visibleMembers.has(id))]
      .map((id) => schemes.get(id))
      .find((s): s is DeployScheme => !!s && s.stages.length > 0) ?? null;

    const repoIds = (reposByProduct.get(product.id) ?? []).map((r) => r.id);
    const rawDeploys = await readDeploymentsForRepos(acc, repoIds);
    const deployedByMap = new Map(rawDeploys.map((d) => [d.id, d.deployedBy]));
    const allDeploys: EnrichedDeploy[] = withRollbacks(rawDeploys).flatMap((d) => {
      const repo = repoById.get(d.repoId);
      if (!repo) return [];
      return [classifyDeploy({ ...d, deployedBy: deployedByMap.get(d.id) ?? null }, product.id, repo, prodScheme)];
    });
    const deploys = allDeploys.filter((d) => d.isStandardOrScheme);

    const prodReleases = releaseList.items.filter((r) => r.productId === product.id);
    const currentProdDep = deploys.find((d) => d.envKind === 'prod') ?? null;
    const latestReleased = prodReleases
      .filter((r) => r.state === 'released' && r.releasedAt)
      .sort((a, b) => (b.releasedAt ?? '').localeCompare(a.releasedAt ?? ''))[0] ?? null;

    let targetDeploy: EnrichedDeploy | null = null;
    let targetRelease: ReleaseListItem | null = null;
    if (parsed.kind === 'deploy') {
      targetDeploy = allDeploys.find((d) => d.id === parsed.id) ?? null;
      if (!targetDeploy) {
        const single = (await readDeploymentsForRepos(acc, repoIds, parsed.id))[0];
        if (!single) return null;
        const repo = repoById.get(single.repoId);
        if (!repo) return null;
        targetDeploy = classifyDeploy({ ...single, rollback: false }, product.id, repo, prodScheme);
      }
      targetRelease = matchReleaseForDeploy(targetDeploy, prodReleases);
    } else {
      targetRelease = prodReleases.find((r) => r.id === parsed.id) ?? null;
      if (!targetRelease) return null;
    }

    const versionKey = parsed.key;
    const envKind: VersionEnvKind = targetDeploy ? targetDeploy.envKind : (targetRelease!.state === 'released' ? 'prod' : 'test');
    const stageName = targetDeploy ? targetDeploy.stageName : (targetRelease!.state === 'released' ? 'Прод' : 'Релиз');
    const envLabel = targetDeploy ? targetDeploy.envLabel : envBadgeLabel(envKind, stageName);
    const version = targetDeploy ? targetDeploy.version : (targetRelease!.version || targetRelease!.name);
    const at = targetDeploy
      ? targetDeploy.at.toISOString()
      : (targetRelease!.releasedAt ?? targetRelease!.startedAt ?? targetRelease!.closedAt ?? now.toISOString());
    const rollback = targetDeploy?.rollback ?? false;

    const replacesDep = targetDeploy
      ? allDeploys.find((d) => d.id !== targetDeploy!.id && d.repoId === targetDeploy!.repoId
        && d.environment.toLowerCase() === targetDeploy!.environment.toLowerCase()
        && (d.at.getTime() < targetDeploy!.at.getTime()
          || (d.at.getTime() === targetDeploy!.at.getTime() && d.id < targetDeploy!.id))) ?? null
      : null;

    const currentProd = envKind === 'prod'
      ? null
      : currentProdDep
        ? { versionKey: currentProdDep.versionKey, version: currentProdDep.version, at: currentProdDep.at.toISOString() }
        : latestReleased
          ? { versionKey: formatVersionKey('release', latestReleased.id), version: latestReleased.version || latestReleased.name, at: latestReleased.releasedAt! }
          : null;

    let added: VersionChangeItem[] = [];
    let fixed: VersionChangeItem[] = [];
    let mrCount = 0;
    let sourceNote = 'список собран из задач выкладки';
    if (targetDeploy) {
      const fromDeploy = await readDeployChangeTasks(acc, viewer, targetDeploy.id);
      added = fromDeploy.added;
      fixed = fromDeploy.fixed;
      mrCount = fromDeploy.mrCount;
    }
    if (!added.length && !fixed.length && targetRelease) {
      const relTasks = await readReleaseTasks(viewer, targetRelease.boardId);
      if (relTasks?.tasks.length) {
        const relevant = targetRelease.state === 'released'
          ? relTasks.tasks.filter((t) => t.closed)
          : relTasks.tasks.filter((t) => t.closed || t.statusKey === 'review' || t.code !== null);
        const taskList = relevant.length ? relevant : relTasks.tasks;
        const mrMap = await readMrIidsByTasks(acc, taskList.map((t) => t.id));
        const mrs = new Set<number>();
        for (const t of taskList) {
          const mrIids = mrMap.get(t.id) ?? [];
          for (const iid of mrIids) mrs.add(iid);
          const item: VersionChangeItem = {
            id: t.id,
            key: t.key,
            title: t.title,
            statusKey: t.statusKey,
            statusName: t.statusName,
            closed: t.closed,
            waitingCheck: !t.closed && t.statusKey === 'review',
            mrIids,
          };
          if (classifyChangeItem({ foundIn: t.foundIn, labels: t.labels }) === 'fixed') fixed.push(item);
          else added.push(item);
        }
        mrCount = mrs.size;
        sourceNote = 'список собран из задач связанного релиза';
      }
    }

    const { ratings, comments } = await readVersionRatingsAndComments(acc, viewer, product.id, versionKey);

    const timelineEntries = deploys.length
      ? deploys.map((d) => ({
          versionKey: d.versionKey,
          label: d.version,
          envKind: d.envKind,
          envLabel: d.envLabel,
          at: d.at.toISOString(),
          rollback: d.rollback,
          tasksCount: null as number | null,
        }))
      : prodReleases
          .filter((r) => r.releasedAt || r.startedAt)
          .map((r) => ({
            versionKey: formatVersionKey('release', r.id),
            label: r.version || r.name,
            envKind: (r.state === 'released' ? 'prod' : 'test') as VersionEnvKind,
            envLabel: r.state === 'released' ? 'ПРОД' : 'В РАБОТЕ',
            at: r.releasedAt ?? r.startedAt!,
            rollback: false,
            tasksCount: r.closed,
          }));
    const timeline = buildVersionTimeline(timelineEntries, now);

    const othersAll: VersionOtherItem[] = timelineEntries
      .filter((e) => e.versionKey !== versionKey)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .map((e) => ({
        versionKey: e.versionKey,
        version: e.label,
        envKind: e.envKind,
        envLabel: e.envLabel,
        at: e.at,
        rollback: e.rollback,
        subtitle: e.rollback ? 'откат' : e.tasksCount != null ? `${e.tasksCount} задач` : null,
      }));

    const sharedBranches = new Set(prodScheme ? stageBranches(prodScheme) : []);
    const defaultBranches = new Set((reposByProduct.get(product.id) ?? []).flatMap((r) => (r.defaultBranch ? [r.defaultBranch] : [])));
    const safeBranch = targetDeploy ? safeBranchLabel(targetDeploy.ref, sharedBranches, defaultBranches) : null;
    const buildTypeLabel = rollback
      ? `${stageName.toLowerCase()} · откат`
      : envKind === 'prod'
        ? 'прод · стабильная'
        : envKind === 'preprod'
          ? 'предпрод · проверка'
          : envKind === 'test'
            ? 'тест · сборка-кандидат'
            : stageName.toLowerCase();

    const activeRelease = prodReleases.find((r) => r.state === 'active') ?? targetRelease;
    const waitingCheck = [...added, ...fixed].filter((c) => c.waitingCheck).length;
    let nextWaitingReview = activeRelease && targetRelease && activeRelease.id === targetRelease.id ? waitingCheck : 0;
    if (activeRelease && activeRelease.state === 'active' && (!targetRelease || activeRelease.id !== targetRelease.id)) {
      const activeTasks = await readReleaseTasks(viewer, activeRelease.boardId);
      nextWaitingReview = (activeTasks?.tasks ?? []).filter((t) => !t.closed && t.statusKey === 'review').length;
    }

    return {
      productId: product.id,
      productName: product.title,
      versionKey,
      source: parsed.kind,
      version,
      envKind,
      envLabel,
      stageName,
      buildTypeLabel,
      at,
      deployedBy: targetDeploy?.deployedBy ?? targetRelease?.ownerName ?? null,
      rollback,
      replaces: replacesDep ? { versionKey: replacesDep.versionKey, version: replacesDep.version } : null,
      currentProd,
      release: targetRelease
        ? {
            id: targetRelease.id,
            boardId: targetRelease.boardId,
            name: targetRelease.name,
            version: targetRelease.version,
            state: targetRelease.state,
            total: targetRelease.total,
            closed: targetRelease.closed,
            percent: targetRelease.percent,
            endsOn: targetRelease.endsOn,
            forecast: targetRelease.forecast,
          }
        : null,
      timeline,
      recentChips: othersAll.slice(0, 4),
      changes: {
        added,
        fixed,
        total: added.length + fixed.length,
        waitingCheck,
        sourceNote,
      },
      ratings,
      comments,
      meta: {
        productName: product.title,
        version,
        buildType: buildTypeLabel,
        deployedAt: at,
        releaseLabel: targetRelease ? [targetRelease.version, targetRelease.name].filter(Boolean).join(' · ') : null,
        tasksCount: added.length + fixed.length,
        mrCount,
        branch: safeBranch,
        sha: targetDeploy ? targetDeploy.sha.slice(0, 10) : null,
        commitUrl: targetDeploy ? buildGitUrl(targetDeploy.repo, 'commit', targetDeploy.sha) : null,
        repoName: targetDeploy?.repo.name ?? null,
      },
      next: activeRelease && activeRelease.state === 'active'
        ? {
            releaseBoardId: activeRelease.boardId,
            releaseName: activeRelease.name,
            releaseVersion: activeRelease.version,
            openTasks: Math.max(0, activeRelease.total - activeRelease.closed),
            totalTasks: activeRelease.total,
            waitingReview: nextWaitingReview,
            endsOn: activeRelease.endsOn,
            forecast: activeRelease.forecast,
          }
        : null,
      others: othersAll.slice(0, 6),
      subscribed: subscribedSet.has(product.id),
      projects: [...visibleTitles.entries()]
        .map(([id, title]) => ({ id, title }))
        .sort((a, b) => Number(b.id === product.id) - Number(a.id === product.id) || a.title.localeCompare(b.title, 'ru')),
    };
  });
}
