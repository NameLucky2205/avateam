// Общие запросы к БД для экрана «Версии всех продуктов» и «Страницы версии» (GitLab #393).
import { pool } from '../db.js';
import type { GitProvider } from '../git/urls.js';
import { stageOf } from '../git/deployments.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import type { DeployView } from './code-path-rules.js';
import { stageIndexByEnvironment, type DeployScheme, type StageKind } from './deploy-scheme-rules.js';
import { httpError } from './intake-common.js';
import { readScopeOf } from './project-access.js';
import { projectLogoUrl } from './project-logo.js';
import type { ReleaseListItem } from './release-list.js';
import {
  envBadgeLabel,
  extractVersionTag,
  formatVersionKey,
  normalizeEnvKind,
  safeVersionLabel,
  type VersionEnvKind,
  type VersionKey,
} from './product-versions-rules.js';

/** Сколько последних успешных выкладок читаем на каждую пару (репозиторий, окружение). */
export const DEPLOY_PER_ENV_LIMIT = 60;

export interface ProductBase {
  id: number;
  title: string;
  logoUrl: string | null;
}

export interface RepoInfo {
  id: number;
  name: string;
  provider: GitProvider;
  baseUrl: string;
  projectPath: string;
  defaultBranch: string | null;
}

export interface EnrichedDeploy extends DeployView {
  productId: number;
  repo: RepoInfo;
  envKind: VersionEnvKind;
  envLabel: string;
  stageName: string;
  /** true для стандартных окружений (prod/preprod/test) и этапов из схемы выкладки; false — для временных review-окружений. */
  isStandardOrScheme: boolean;
  version: string;
  versionKey: VersionKey;
  deployedBy: string | null;
}

interface SchemeStageRow {
  project_id: string;
  enabled: boolean;
  use_product: boolean;
  review_on: 'opened' | 'merged' | 'deployed';
  stage_id: string | null;
  name: string | null;
  kind: StageKind | null;
  repo_id: string | null;
  branch: string | null;
  environment: string | null;
}

export function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Доступно сотрудникам');
}

export async function readVisibleProducts(acc: number, viewer: Viewer, onlyProductId: number | null): Promise<ProductBase[]> {
  const scope = await readScopeOf(viewer);
  const params: unknown[] = [acc];
  const readScope = recordReadScopeSql(viewer, params, scope);
  const onlySql = onlyProductId == null ? '' : `AND r.id = $${params.push(onlyProductId)}`;
  const { rows } = await pool.query<{ id: string; title: string; logo_hash: string | null }>(
    `SELECT r.id, r.title, pc.logo_hash
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'project'
       JOIN project_code pc ON pc.project_id = r.id AND pc.account_id = r.account_id AND pc.is_product_root
      WHERE r.account_id = $1 AND r.deleted_at IS NULL ${onlySql} ${readScope}
      ORDER BY lower(r.title), r.id`,
    params,
  );
  return rows.map((r) => ({ id: Number(r.id), title: r.title, logoUrl: projectLogoUrl(Number(r.id), r.logo_hash) }));
}

export async function readSchemesByProject(acc: number, projectIds: readonly number[]): Promise<Map<number, DeployScheme>> {
  const out = new Map<number, DeployScheme>();
  if (!projectIds.length) return out;
  const { rows } = await pool.query<SchemeStageRow>(
    `SELECT s.project_id, s.enabled, s.use_product, s.review_on, st.id AS stage_id, st.name, st.kind,
            t.repo_id, t.branch, t.environment
       FROM project_deploy_schemes s
       LEFT JOIN project_deploy_stages st ON st.project_id = s.project_id
       LEFT JOIN project_deploy_targets t ON t.stage_id = st.id
      WHERE s.account_id = $1 AND s.enabled AND NOT s.use_product AND s.project_id = ANY($2::bigint[])
      ORDER BY s.project_id, st.position, st.id, t.repo_id NULLS FIRST`,
    [acc, [...new Set(projectIds)]],
  );
  for (const r of rows) {
    const pid = Number(r.project_id);
    const scheme = out.get(pid) ?? { enabled: r.enabled, reviewOn: r.review_on, stages: [] };
    out.set(pid, scheme);
    if (r.stage_id == null || !r.name || !r.kind) continue;
    let stage = scheme.stages.at(-1);
    if (stage?.id !== Number(r.stage_id)) {
      stage = { id: Number(r.stage_id), name: r.name, kind: r.kind, targets: [] };
      scheme.stages.push(stage);
    }
    if (r.branch && r.environment) {
      stage.targets.push({ repoId: r.repo_id == null ? null : Number(r.repo_id), branch: r.branch, environment: r.environment });
    }
  }
  return out;
}

/**
 * Репозитории видимых проектов, входящих в продукты. Репозитории закрытых проектов не
 * читаем вовсе, чтобы их выкладки и ветки не протекли наружу.
 */
export async function readProductRepos(
  acc: number,
  productMembers: ReadonlyMap<number, readonly number[]>,
  visibleProjects: ReadonlySet<number>,
): Promise<{ reposByProduct: Map<number, RepoInfo[]>; repoById: Map<number, RepoInfo>; productIdsByRepo: Map<number, number[]> }> {
  const allProjectIds = [...new Set([...productMembers.values()].flat().filter((id) => visibleProjects.has(id)))];
  const reposByProduct = new Map<number, RepoInfo[]>();
  const repoById = new Map<number, RepoInfo>();
  const productIdsByRepo = new Map<number, number[]>();
  if (!allProjectIds.length) return { reposByProduct, repoById, productIdsByRepo };

  const { rows } = await pool.query<{
    project_id: string; id: string; title: string; provider: GitProvider; base_url: string; project_path: string; default_branch: string | null;
  }>(
    `SELECT pr.project_id, g.id, g.title, g.provider, g.base_url, g.project_path, g.default_branch
       FROM project_repos pr
       JOIN git_repos g ON g.id = pr.repo_id AND g.account_id = $1
      WHERE pr.account_id = $1 AND pr.project_id = ANY($2::bigint[])
      ORDER BY g.is_primary DESC, lower(g.project_path)`,
    [acc, allProjectIds],
  );
  const projectRepos = new Map<number, RepoInfo[]>();
  for (const r of rows) {
    const info: RepoInfo = {
      id: Number(r.id),
      name: r.title || r.project_path,
      provider: r.provider,
      baseUrl: r.base_url,
      projectPath: r.project_path,
      defaultBranch: r.default_branch,
    };
    repoById.set(info.id, info);
    const pid = Number(r.project_id);
    const list = projectRepos.get(pid) ?? [];
    list.push(info);
    projectRepos.set(pid, list);
  }
  for (const [productId, members] of productMembers) {
    const seen = new Set<number>();
    const list: RepoInfo[] = [];
    for (const memberId of members) {
      if (!visibleProjects.has(memberId)) continue;
      for (const repo of projectRepos.get(memberId) ?? []) {
        if (seen.has(repo.id)) continue;
        seen.add(repo.id);
        list.push(repo);
        const owners = productIdsByRepo.get(repo.id) ?? [];
        if (!owners.includes(productId)) owners.push(productId);
        productIdsByRepo.set(repo.id, owners);
      }
    }
    reposByProduct.set(productId, list);
  }
  return { reposByProduct, repoById, productIdsByRepo };
}

export async function readDeploymentsForRepos(
  acc: number,
  repoIds: readonly number[],
  onlyDeploymentId?: number,
): Promise<Array<{
  id: number; repoId: number; environment: string; tier: string; status: string; sha: string; ref: string;
  pushEventId: number | null; at: Date; deployedBy: string | null;
}>> {
  if (!repoIds.length) return [];
  const uniqueRepos = [...new Set(repoIds)];
  type Row = {
    id: string; repo_id: string; environment: string; tier: string; status: string; sha: string; ref: string;
    push_event_id: string | null; at: Date; deployed_by: string | null;
  };
  let rows: Row[];
  if (onlyDeploymentId != null) {
    const res = await pool.query<Row>(
      `SELECT d.id, d.repo_id, d.environment, d.tier, d.status, d.sha, d.ref, d.push_event_id,
              COALESCE(d.status_changed_at, d.created_at) AS at,
              NULLIF(btrim(COALESCE(e.payload->'user'->>'name', e.payload->'user'->>'username', '')), '') AS deployed_by
         FROM git_deployments d
         LEFT JOIN git_events e ON e.id = d.event_id AND e.account_id = d.account_id
        WHERE d.account_id = $1 AND d.repo_id = ANY($2::bigint[]) AND d.status = 'success' AND d.id = $3
        LIMIT 1`,
      [acc, uniqueRepos, onlyDeploymentId],
    );
    rows = res.rows;
  } else {
    // Оконная разбивка по (repo_id, lower(environment)) гарантирует, что шумное тестовое
    // или review-окружение одного продукта не вытеснит продовые выкладки других продуктов.
    const res = await pool.query<Row>(
      `WITH ranked AS (
         SELECT d.id, d.repo_id, d.environment, d.tier, d.status, d.sha, d.ref, d.push_event_id, d.event_id,
                COALESCE(d.status_changed_at, d.created_at) AS at,
                row_number() OVER (
                  PARTITION BY d.repo_id, lower(d.environment)
                  ORDER BY COALESCE(d.status_changed_at, d.created_at) DESC, d.id DESC
                ) AS rn
           FROM git_deployments d
          WHERE d.account_id = $1 AND d.repo_id = ANY($2::bigint[]) AND d.status = 'success'
       )
       SELECT r.id, r.repo_id, r.environment, r.tier, r.status, r.sha, r.ref, r.push_event_id, r.at,
              NULLIF(btrim(COALESCE(e.payload->'user'->>'name', e.payload->'user'->>'username', '')), '') AS deployed_by
         FROM ranked r
         LEFT JOIN git_events e ON e.id = r.event_id AND e.account_id = $1
        WHERE r.rn <= $3
        ORDER BY r.at DESC, r.id DESC`,
      [acc, uniqueRepos, DEPLOY_PER_ENV_LIMIT],
    );
    rows = res.rows;
  }
  return rows.map((r) => ({
    id: Number(r.id),
    repoId: Number(r.repo_id),
    environment: r.environment,
    tier: r.tier,
    status: r.status,
    sha: r.sha,
    ref: r.ref,
    pushEventId: r.push_event_id == null ? null : Number(r.push_event_id),
    at: new Date(r.at),
    deployedBy: r.deployed_by,
  }));
}

export async function readUserSubscriptions(acc: number, userId: number, productIds: readonly number[]): Promise<Set<number>> {
  if (!productIds.length) return new Set();
  const { rows } = await pool.query<{ product_id: string }>(
    `SELECT product_id FROM dev_product_subscriptions
      WHERE account_id = $1 AND user_id = $2 AND product_id = ANY($3::bigint[])`,
    [acc, userId, [...new Set(productIds)]],
  );
  return new Set(rows.map((r) => Number(r.product_id)));
}

export function classifyDeploy(
  d: DeployView & { deployedBy: string | null },
  productId: number,
  repo: RepoInfo,
  scheme: DeployScheme | null,
): EnrichedDeploy {
  const stageIdx = scheme ? stageIndexByEnvironment(scheme, d.repoId, d.environment) : -1;
  const stage = stageIdx >= 0 ? scheme!.stages[stageIdx]! : null;
  const fallbackStage = stageOf(d.environment, d.tier);
  const envKind = normalizeEnvKind(stage?.kind, fallbackStage);
  const isStandardOrScheme = stage !== null || envKind === 'prod' || envKind === 'preprod' || envKind === 'test';
  // Временные окружения вне схемы (например review/secret-branch) не показываем дословно.
  const stageName = stage?.name
    ?? (envKind === 'prod' ? 'Прод' : envKind === 'preprod' ? 'Предпрод' : envKind === 'test' ? 'Тест' : 'Стенд');
  return {
    ...d,
    productId,
    repo,
    envKind,
    envLabel: envBadgeLabel(envKind, stageName),
    stageName,
    isStandardOrScheme,
    version: safeVersionLabel(d.ref, d.sha),
    versionKey: formatVersionKey('deploy', d.id),
    deployedBy: d.deployedBy,
  };
}

function normalizeReleaseVersion(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/^v(?=\d)/i, '').toLowerCase();
  return clean || null;
}

export function matchReleaseForDeploy(
  deploy: EnrichedDeploy,
  productReleases: readonly ReleaseListItem[],
): ReleaseListItem | null {
  const tag = extractVersionTag(deploy.ref)?.toLowerCase() ?? null;
  if (tag) {
    const exact = productReleases.find((r) => normalizeReleaseVersion(r.version) === tag);
    if (exact) return exact;
    // Префиксное совпадение только по границе разделителя (0.7 → 0.7.0-rc2, но не 1.1 → 1.10.0), берём самый длинный.
    let best: { item: ReleaseListItem; len: number } | null = null;
    for (const r of productReleases) {
      const rv = normalizeReleaseVersion(r.version);
      if (!rv || !tag.startsWith(rv)) continue;
      const tail = tag.slice(rv.length);
      if (tail.length > 0 && !/^[.\-+]/.test(tail)) continue;
      if (!best || rv.length > best.len) best = { item: r, len: rv.length };
    }
    if (best) return best.item;
  }
  if (deploy.envKind === 'test' || deploy.envKind === 'preprod') {
    return productReleases.find((r) => r.state === 'active') ?? null;
  }
  if (deploy.envKind === 'prod') {
    const released = productReleases
      .filter((r) => r.state === 'released')
      .sort((a, b) => Date.parse(b.releasedAt ?? b.closedAt ?? '') - Date.parse(a.releasedAt ?? a.closedAt ?? '') || b.id - a.id);
    if (!released.length) return null;
    const deployMs = deploy.at.getTime();
    const atOrBefore = released.find((r) => {
      const t = Date.parse(r.releasedAt ?? r.closedAt ?? '');
      return !Number.isNaN(t) && t <= deployMs + 86_400_000;
    });
    return atOrBefore ?? released[0]!;
  }
  return null;
}
