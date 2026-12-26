// Чтение экрана «Версии всех продуктов» (GitLab #393, Figma 456:4195).
// Все числа и репозитории строго ограничены правами смотрящего.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { withRollbacks } from './code-path-rules.js';
import type { DeployScheme } from './deploy-scheme-rules.js';
import { readScopeForRecords, readScopeOf } from './project-access.js';
import { projectsOfProducts, visibleProductsOf } from './products.js';
import { readReleaseList, type ReleaseListItem } from './release-list.js';
import { visibleProjectsAmong } from './visible-projects.js';
import {
  buildCadence6m,
  formatVersionKey,
  selectRecentVersions,
  summarizeRatings,
  type VersionRatingsSummary,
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
  type ProductBase,
} from './product-versions-shared.js';
import type {
  ExternalInstallationsGroup,
  ProductVersionRow,
  ProductVersionsOverview,
  RecentVersionCard,
  VersionQuickLink,
  VersionStandSlot,
} from './product-versions-types.js';

export { readVersionPage } from './product-version-page.js';

const EMPTY_RATINGS: VersionRatingsSummary = { ok: 0, minor: 0, major: 0, total: 0 };

function pickTestDeploy(list: readonly EnrichedDeploy[]): EnrichedDeploy | null {
  return list.find((d) => d.envKind === 'test') ?? list.find((d) => d.envKind === 'preprod') ?? null;
}

async function readRatingSummaries(
  acc: number,
  productIds: readonly number[],
): Promise<Map<string, VersionRatingsSummary>> {
  const out = new Map<string, VersionRatingsSummary>();
  if (!productIds.length) return out;
  const { rows } = await pool.query<{ product_id: string; version_key: string; rating: VersionRatingValue }>(
    `SELECT product_id, version_key, rating
       FROM dev_version_ratings
      WHERE account_id = $1 AND product_id = ANY($2::bigint[])`,
    [acc, [...new Set(productIds)]],
  );
  const grouped = new Map<string, Array<{ rating: VersionRatingValue }>>();
  for (const r of rows) {
    const k = `${r.product_id}:${r.version_key}`;
    const list = grouped.get(k) ?? [];
    list.push({ rating: r.rating });
    grouped.set(k, list);
  }
  for (const [k, list] of grouped) out.set(k, summarizeRatings(list));
  return out;
}

/** Внешние проекты (внедрения у заказчиков), видимые смотрящему. */
async function readExternalGroups(
  acc: number,
  viewer: Viewer,
  visibleProductMap: ReadonlyMap<number, ProductBase>,
  releases: readonly ReleaseListItem[],
  onlyProductId: number | null,
): Promise<ExternalInstallationsGroup[]> {
  const scope = await readScopeOf(viewer);
  const params: unknown[] = [acc];
  const readScope = recordReadScopeSql(viewer, params, scope);
  const { rows } = await pool.query<{
    id: string; title: string; status: string | null; parent_id: string | null;
  }>(
    `SELECT r.id, r.title, s.name AS status, pc.parent_project_id AS parent_id
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'project'
       JOIN project_code pc ON pc.project_id = r.id AND pc.account_id = r.account_id AND pc.project_kind = 'external'
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.deleted_at IS NULL AND COALESCE(s.active, true) ${readScope}
      ORDER BY lower(r.title), r.id`,
    params,
  );
  if (!rows.length) return [];

  const extProducts = await visibleProductsOf(viewer, rows.map((r) => Number(r.id)));
  const grouped = new Map<number | null, Array<{ id: number; title: string; status: string | null }>>();
  for (const r of rows) {
    const id = Number(r.id);
    const parentProd = extProducts.get(id)?.id ?? null;
    if (onlyProductId !== null && parentProd !== onlyProductId) continue;
    const key = parentProd !== null && visibleProductMap.has(parentProd) ? parentProd : null;
    const list = grouped.get(key) ?? [];
    list.push({ id, title: r.title, status: r.status });
    grouped.set(key, list);
  }

  const out: ExternalInstallationsGroup[] = [];
  for (const [prodId, projects] of grouped) {
    const prod = prodId == null ? null : visibleProductMap.get(prodId) ?? null;
    const activeRel = prodId == null ? null : releases.find((r) => r.productId === prodId && (r.state === 'active' || r.state === 'planned'));
    out.push({
      productId: prodId,
      title: prod ? `${prod.title} · у заказчиков` : 'Проекты у заказчиков',
      installationsCount: projects.length,
      projects,
      nextReleaseName: activeRel ? (activeRel.version || activeRel.name) : null,
    });
  }
  return out.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
}

/** Видимое число задач и задач на проверке по выкладкам. */
async function readDeploymentTaskCounts(
  acc: number,
  viewer: Viewer,
  deploymentIds: readonly number[],
): Promise<Map<number, { total: number; waitingReview: number }>> {
  const out = new Map<number, { total: number; waitingReview: number }>();
  if (!deploymentIds.length) return out;
  const { rows: raw } = await pool.query<{ deployment_id: string; record_id: string }>(
    `SELECT deployment_id, record_id FROM git_record_deliveries
      WHERE account_id = $1 AND deployment_id = ANY($2::bigint[])`,
    [acc, [...new Set(deploymentIds)]],
  );
  if (!raw.length) return out;
  const recordIds = [...new Set(raw.map((r) => Number(r.record_id)))];
  const params: unknown[] = [acc, recordIds];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, recordIds));
  const { rows: visible } = await pool.query<{ id: string; open: boolean; review: boolean }>(
    `SELECT r.id, ${RECORD_OPEN_SQL} AS open, COALESCE(s.key = 'review', false) AS review
       FROM records r
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL} ${scope}`,
    params,
  );
  const stateByRecord = new Map(visible.map((r) => [Number(r.id), { open: r.open, review: r.review }]));
  for (const row of raw) {
    const st = stateByRecord.get(Number(row.record_id));
    if (!st) continue;
    const depId = Number(row.deployment_id);
    const cur = out.get(depId) ?? { total: 0, waitingReview: 0 };
    cur.total += 1;
    if (st.open && st.review) cur.waitingReview += 1;
    out.set(depId, cur);
  }
  return out;
}

/** Сводка «Версии всех продуктов» (L1 или L2 внутри продукта). */
export async function readProductVersionsOverview(
  viewer: Viewer,
  projectId: number | null,
  now: Date = new Date(),
): Promise<ProductVersionsOverview> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const releaseList = await readReleaseList(viewer, projectId);
    let onlyProductId: number | null = null;
    if (projectId !== null) {
      if (!releaseList.product) {
        return { checkedAt: now.toISOString(), product: null, recent: [], products: [], externalGroups: [], creatable: releaseList.creatable, allSubscribed: false };
      }
      onlyProductId = releaseList.product.id;
    }

    const products = await readVisibleProducts(acc, viewer, onlyProductId);
    const productIds = products.map((p) => p.id);
    const productMap = new Map(products.map((p) => [p.id, p]));
    const memberMap = await projectsOfProducts(productIds);
    const allMemberIds = [...new Set([...memberMap.values()].flat())];
    const [visibleMembers, schemes, ratingsByKey, subscriptions, externalGroups] = await Promise.all([
      visibleProjectsAmong(viewer, allMemberIds),
      readSchemesByProject(acc, allMemberIds),
      readRatingSummaries(acc, productIds),
      readUserSubscriptions(acc, viewer.userId, productIds),
      readExternalGroups(acc, viewer, productMap, releaseList.items, onlyProductId),
    ]);

    const { reposByProduct, repoById, productIdsByRepo } = await readProductRepos(acc, memberMap, visibleMembers);
    const allRepoIds = [...repoById.keys()];
    const rawDeploys = await readDeploymentsForRepos(acc, allRepoIds);
    const rolledDeploys = withRollbacks(rawDeploys);
    const deployedByMap = new Map(rawDeploys.map((d) => [d.id, d.deployedBy]));

    const deploysByProduct = new Map<number, EnrichedDeploy[]>();
    const schemeByProduct = new Map<number, DeployScheme | null>();
    for (const prod of products) {
      const members = (memberMap.get(prod.id) ?? [prod.id]).filter((id) => visibleMembers.has(id));
      const prodScheme = [prod.id, ...members].map((id) => schemes.get(id)).find((s): s is DeployScheme => !!s && s.stages.length > 0) ?? null;
      schemeByProduct.set(prod.id, prodScheme);
      deploysByProduct.set(prod.id, []);
    }

    for (const dep of rolledDeploys) {
      const repo = repoById.get(dep.repoId);
      if (!repo) continue;
      for (const prodId of productIdsByRepo.get(dep.repoId) ?? []) {
        const enriched = classifyDeploy(
          { ...dep, deployedBy: deployedByMap.get(dep.id) ?? null },
          prodId,
          repo,
          schemeByProduct.get(prodId) ?? null,
        );
        if (!enriched.isStandardOrScheme) continue;
        deploysByProduct.get(prodId)!.push(enriched);
      }
    }

    const highlightDeployIds: number[] = [];
    for (const prod of products) {
      const list = deploysByProduct.get(prod.id) ?? [];
      const prodDep = list.find((d) => d.envKind === 'prod');
      const testDep = pickTestDeploy(list);
      if (prodDep) highlightDeployIds.push(prodDep.id);
      if (testDep) highlightDeployIds.push(testDep.id);
    }
    const deployTaskCounts = await readDeploymentTaskCounts(acc, viewer, highlightDeployIds);

    const recentCandidates: RecentVersionCard[] = [];
    const rows: ProductVersionRow[] = products.map((prod) => {
      const members = (memberMap.get(prod.id) ?? [prod.id]).filter((id) => visibleMembers.has(id));
      const prodScheme = schemeByProduct.get(prod.id) ?? null;
      const prodReleases = releaseList.items.filter((r) => r.productId === prod.id);
      const deploys = deploysByProduct.get(prod.id) ?? [];

      const hasPreprodStage = prodScheme?.stages.some((s) => s.kind === 'preprod') ?? false;
      const hasTestStage = prodScheme?.stages.some((s) => s.kind === 'test' || s.kind === 'preprod') ?? false;
      const prodDep = deploys.find((d) => d.envKind === 'prod') ?? null;
      const testDep = pickTestDeploy(deploys);
      const preprodDep = deploys.find((d) => d.envKind === 'preprod') ?? null;
      const latestReleased = prodReleases
        .filter((r) => r.state === 'released' && r.releasedAt)
        .sort((a, b) => (b.releasedAt ?? '').localeCompare(a.releasedAt ?? ''))[0] ?? null;

      const buildDeploySlot = (dep: EnrichedDeploy, isTest: boolean): VersionStandSlot => {
        const matched = matchReleaseForDeploy(dep, prodReleases);
        const counts = deployTaskCounts.get(dep.id);
        return {
          versionKey: dep.versionKey,
          source: 'deploy',
          version: dep.version,
          sha: dep.sha.slice(0, 8),
          at: dep.at.toISOString(),
          envKind: dep.envKind,
          envLabel: dep.envLabel,
          stageName: dep.stageName,
          rollback: dep.rollback,
          ratings: ratingsByKey.get(`${prod.id}:${dep.versionKey}`) ?? EMPTY_RATINGS,
          releaseBoardId: matched?.boardId ?? null,
          releaseName: matched?.name ?? null,
          tasksCount: counts?.total ?? (matched ? matched.closed : null),
          waitingReviewCount: isTest ? (counts?.waitingReview ?? null) : null,
          preprodNote: isTest && hasPreprodStage && !preprodDep ? 'предпрод: ещё не выкладывали' : null,
        };
      };

      const prodSlot: VersionStandSlot | null = prodDep
        ? buildDeploySlot(prodDep, false)
        : latestReleased
          ? {
              versionKey: formatVersionKey('release', latestReleased.id),
              source: 'release',
              version: latestReleased.version || latestReleased.name,
              sha: null,
              at: latestReleased.releasedAt!,
              envKind: 'prod',
              envLabel: 'ПРОД',
              stageName: 'Релиз',
              rollback: false,
              ratings: ratingsByKey.get(`${prod.id}:${formatVersionKey('release', latestReleased.id)}`) ?? EMPTY_RATINGS,
              releaseBoardId: latestReleased.boardId,
              releaseName: latestReleased.name,
              tasksCount: latestReleased.closed,
              waitingReviewCount: null,
              preprodNote: null,
            }
          : null;

      const testSlot: VersionStandSlot | null = testDep ? buildDeploySlot(testDep, true) : null;

      for (const slot of [testSlot, prodSlot]) {
        if (!slot) continue;
        recentCandidates.push({
          productId: prod.id,
          productName: prod.title,
          versionKey: slot.versionKey,
          source: slot.source,
          version: slot.version,
          envKind: slot.envKind,
          envLabel: slot.envLabel,
          at: slot.at,
          rollback: slot.rollback,
          ratings: slot.ratings,
        });
      }

      const activeRelease = prodReleases.find((r) => r.state === 'active')
        ?? prodReleases.find((r) => r.state === 'planned')
        ?? prodReleases.find((r) => r.state === 'draft')
        ?? null;

      const prodDeployDates = deploys.filter((d) => d.envKind === 'prod').map((d) => d.at);
      const releaseDates = prodReleases
        .filter((r) => r.state === 'released' && r.releasedAt)
        .map((r) => new Date(r.releasedAt!));
      const cadence6m = buildCadence6m(prodDeployDates.length ? prodDeployDates : releaseDates, now);

      const latestVersions: VersionQuickLink[] = [
        ...deploys.slice(0, 8).map((d): VersionQuickLink => ({
          versionKey: d.versionKey,
          version: d.version,
          envKind: d.envKind,
          envLabel: d.envLabel,
          at: d.at.toISOString(),
          rollback: d.rollback,
        })),
        ...prodReleases
          .filter((r) => r.state === 'released' && r.releasedAt)
          .sort((a, b) => Date.parse(b.releasedAt!) - Date.parse(a.releasedAt!) || b.id - a.id)
          .slice(0, 4)
          .map((r): VersionQuickLink => ({
            versionKey: formatVersionKey('release', r.id),
            version: r.version || r.name,
            envKind: 'prod',
            envLabel: 'ПРОД',
            at: r.releasedAt!,
            rollback: false,
          })),
      ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 6);

      return {
        productId: prod.id,
        title: prod.title,
        logoUrl: prod.logoUrl,
        projectsCount: Math.max(1, members.length),
        schemeSummary: prodScheme && prodScheme.stages.length
          ? prodScheme.stages.map((s) => s.name.toLowerCase()).join(' → ')
          : null,
        hasTestEnv: hasTestStage || testSlot !== null || (reposByProduct.get(prod.id)?.length ?? 0) === 0,
        prod: prodSlot,
        test: testSlot,
        inWork: activeRelease
          ? {
              id: activeRelease.id,
              boardId: activeRelease.boardId,
              name: activeRelease.name,
              version: activeRelease.version,
              state: activeRelease.state,
              total: activeRelease.total,
              closed: activeRelease.closed,
              percent: activeRelease.percent,
              endsOn: activeRelease.endsOn,
              forecast: activeRelease.forecast,
            }
          : null,
        cadence6m,
        subscribed: subscriptions.has(prod.id),
        latestVersions,
      };
    });

    const recent = selectRecentVersions(recentCandidates, 4);
    const allSubscribed = rows.length > 0 && rows.every((r) => r.subscribed);
    return {
      checkedAt: now.toISOString(),
      product: releaseList.product,
      recent,
      products: rows,
      externalGroups,
      creatable: releaseList.creatable,
      allSubscribed,
    };
  });
}
