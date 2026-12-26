// Схема выкладки проекта в базе (GitLab #383, миграция 0329). Правила — deploy-scheme-rules.ts.
//
// Проект без своей схемы берёт схему продукта, в который входит (GitLab #386). Выбор
// схемы один на всех — activeSchemes. Статус у задачи общий, поэтому события GitLab
// (deploySchemesOfRecords) прав не спрашивают. Всё, что показывают человеку, идёт через
// deploySchemesSeenBy и deploySchemeFor: схему закрытого от него продукта они не отдают.
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import {
  branchOfEnvironment, normalizeDeployScheme, uncoveredRepos,
  type DeployScheme, type ReviewOn, type StageKind,
} from './deploy-scheme-rules.js';
import { productsOfProjects, projectsOfProduct, visibleProductsOf, type ProductRef } from './products.js';
import { visibleProjectTitles } from './visible-projects.js';

interface SchemeRow {
  project_id: string; enabled: boolean; use_product: boolean; review_on: ReviewOn;
  stage_id: string | null; name: string; kind: StageKind;
  repo_id: string | null; branch: string | null; environment: string | null;
}

/** Строка проекта в базе; useProduct — своя схема отложена, действует схема продукта. */
interface StoredScheme { scheme: DeployScheme; useProduct: boolean }

/** Действующая схема; productId — чья она, если взята у продукта, null — своя. */
export interface ActiveScheme extends DeployScheme { productId: number | null }

/** Сохранённые схемы проектов, включая выключенные и отложенные; у кого строки нет — того нет в карте. */
async function loadSchemes(projectIds: readonly number[], db: Db = pool): Promise<Map<number, StoredScheme>> {
  const out = new Map<number, StoredScheme>();
  if (!projectIds.length) return out;
  const { rows } = await db.query<SchemeRow>(
    `SELECT s.project_id, s.enabled, s.use_product, s.review_on, st.id AS stage_id, st.name, st.kind, t.repo_id, t.branch, t.environment
       FROM project_deploy_schemes s
       LEFT JOIN project_deploy_stages st ON st.project_id = s.project_id
       LEFT JOIN project_deploy_targets t ON t.stage_id = st.id
      WHERE s.account_id = $1 AND s.project_id = ANY($2::bigint[])
      ORDER BY s.project_id, st.position, st.id, t.repo_id NULLS FIRST`,
    [await accountId(), [...new Set(projectIds)]]);
  for (const r of rows) {
    const projectId = Number(r.project_id);
    const stored = out.get(projectId) ?? { scheme: { enabled: r.enabled, reviewOn: r.review_on, stages: [] }, useProduct: r.use_product };
    out.set(projectId, stored);
    const { stages } = stored.scheme;
    if (r.stage_id == null) continue;
    let stage = stages.at(-1);
    if (stage?.id !== Number(r.stage_id)) {
      stage = { id: Number(r.stage_id), name: r.name, kind: r.kind, targets: [] };
      stages.push(stage);
    }
    if (r.branch && r.environment) {
      stage.targets.push({ repoId: r.repo_id == null ? null : Number(r.repo_id), branch: r.branch, environment: r.environment });
    }
  }
  return out;
}

async function reposOfProjects(projectIds: readonly number[], db: Db = pool): Promise<Map<number, number[]>> {
  const out = new Map<number, number[]>();
  if (!projectIds.length) return out;
  const { rows } = await db.query<{ project_id: string; repo_id: string }>(
    'SELECT project_id, repo_id FROM project_repos WHERE account_id = $1 AND project_id = ANY($2::bigint[])',
    [await accountId(), [...projectIds]]);
  for (const r of rows) out.set(Number(r.project_id), [...(out.get(Number(r.project_id)) ?? []), Number(r.repo_id)]);
  return out;
}

const works = (stored: StoredScheme | undefined): stored is StoredScheme =>
  !!stored && !stored.useProduct && stored.scheme.enabled && stored.scheme.stages.length > 0;

/** Схема продукта подходит проекту: у него есть репозитории, и каждый описан в каждом этапе. */
const fits = (scheme: DeployScheme, repoIds: readonly number[]): boolean => repoIds.length > 0 && !uncoveredRepos(scheme, repoIds).length;

/**
 * Действующие схемы проектов — единственное место, где выбирают между своей и чужой:
 *   1. есть своя строка — действует она, в том числе выключенная («живём без схемы»);
 *   2. своей нет или она отложена — включённая схема продукта, если она подходит;
 *   3. иначе проекта нет в карте: общие правила.
 * Число запросов от числа проектов не зависит.
 */
async function activeSchemes(projectIds: readonly number[], db: Db = pool): Promise<Map<number, ActiveScheme>> {
  const out = new Map<number, ActiveScheme>();
  const ids = [...new Set(projectIds)];
  const own = await loadSchemes(ids, db);
  const heirs: number[] = [];
  for (const id of ids) {
    const stored = own.get(id);
    if (!stored || stored.useProduct) heirs.push(id);
    else if (works(stored)) out.set(id, { ...stored.scheme, productId: null });
  }
  const products = await productsOfProjects(heirs, db);
  if (!products.size) return out;
  const theirs = await loadSchemes([...products.values()], db);
  const repos = await reposOfProjects([...products.keys()], db);
  for (const [id, productId] of products) {
    const stored = theirs.get(productId);
    if (id !== productId && works(stored) && fits(stored.scheme, repos.get(id) ?? [])) out.set(id, { ...stored.scheme, productId });
  }
  return out;
}

/** Своя схема проекта, какой её сохранили; null — её не заводили. */
export async function getDeployScheme(projectId: number): Promise<DeployScheme | null> {
  return (await loadSchemes([projectId])).get(projectId)?.scheme ?? null;
}

/** Схемы, которые человеку можно показать: своя — всегда, взятая у продукта — если он видит продукт. */
async function seenBy<T extends ActiveScheme>(viewer: Viewer | undefined, schemes: ReadonlyMap<number, T>): Promise<Map<number, T>> {
  const productIds = [...schemes.values()].map((s) => s.productId).filter((id) => id !== null);
  const titles = viewer && productIds.length ? await visibleProjectTitles(viewer, productIds) : new Map<number, string>();
  return new Map([...schemes].filter(([, s]) => s.productId === null || titles.has(s.productId)));
}

/**
 * Действующие схемы задач. Проект задачи — её собственный, иначе проект основной
 * доски (как в projectCodeOfRecord). Нет в карте — задача живёт по общим правилам.
 * Без проверки прав: для событий GitLab, а не для показа.
 */
export async function deploySchemesOfRecords(recordIds: readonly number[], db: Db = pool): Promise<Map<number, ActiveScheme>> {
  const out = new Map<number, ActiveScheme>();
  if (!recordIds.length) return out;
  const { rows } = await db.query<{ id: string; project_id: string }>(
    `SELECT r.id, COALESCE(r.project_id, loc.project_id) AS project_id
       FROM records r
       LEFT JOIN LATERAL (
         SELECT b.project_id
           FROM record_locations l
           JOIN boards b ON b.id = l.board_id AND b.account_id = $1
          WHERE l.record_id = r.id AND l.account_id = $1 AND b.project_id IS NOT NULL
          ORDER BY l.is_primary DESC, l.board_id ASC
          LIMIT 1
       ) loc ON r.project_id IS NULL
      WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND COALESCE(r.project_id, loc.project_id) IS NOT NULL`,
    [await accountId(), [...recordIds]]);
  const schemes = await activeSchemes(rows.map((r) => Number(r.project_id)), db);
  for (const r of rows) {
    const scheme = schemes.get(Number(r.project_id));
    if (scheme) out.set(Number(r.id), scheme);
  }
  return out;
}

/** Те же схемы для показа человеку. Без смотрящего схемы продуктов не отдаются. */
export async function deploySchemesSeenBy(recordIds: readonly number[], viewer: Viewer | undefined): Promise<Map<number, ActiveScheme>> {
  return seenBy(viewer, await deploySchemesOfRecords(recordIds));
}

export async function deploySchemeOfRecord(recordId: number): Promise<ActiveScheme | null> {
  return (await deploySchemesOfRecords([recordId])).get(recordId) ?? null;
}

/**
 * Ветка этапа, из которой едет окружение репозитория. null — окружения нет ни в
 * одной схеме проектов этого репозитория, выкладка считается по основной ветке.
 * Своя схема проекта главнее взятой у продукта.
 */
export async function deployBranch(repoId: number, environment: string): Promise<string | null> {
  const { rows } = await pool.query<{ project_id: string }>(
    'SELECT project_id FROM project_repos WHERE account_id = $1 AND repo_id = $2 ORDER BY project_id',
    [await accountId(), repoId]);
  const ids = rows.map((r) => Number(r.project_id));
  const schemes = await activeSchemes(ids);
  const ordered = ids.flatMap((id) => schemes.get(id) ?? []);
  for (const scheme of [...ordered.filter((s) => s.productId === null), ...ordered.filter((s) => s.productId !== null)]) {
    const branch = branchOfEnvironment(scheme, repoId, environment);
    if (branch) return branch;
  }
  return null;
}

/**
 * Схема проекта глазами человека. О скрытой схеме продукта ответ молчит: без своей это none,
 * а отложенная своя выглядит просто выключенной.
 */
export interface ProjectSchemeView {
  source: 'own' | 'product' | 'none';
  /** Своя (бывает выключенной) или взятая у продукта. */
  scheme: DeployScheme | null;
  /** Продукт, чья схема действует; только при source = 'product'. */
  product: ProductRef | null;
}

export async function deploySchemeFor(projectId: number, viewer: Viewer): Promise<ProjectSchemeView> {
  const stored = (await loadSchemes([projectId])).get(projectId);
  if (stored && !stored.useProduct) return { source: 'own', scheme: stored.scheme, product: null };
  const active = (await activeSchemes([projectId])).get(projectId);
  const product = active && (await visibleProductsOf(viewer, [projectId])).get(projectId);
  if (!active || !product) {
    return { source: stored ? 'own' : 'none', scheme: stored ? { ...stored.scheme, enabled: false } : null, product: null };
  }
  const { productId: _productId, ...scheme } = active;
  return { source: 'product', scheme, product };
}

/** Почему схема видимого продукта в проекте не действует. */
export type SchemeMismatch = { reason: 'off' } | { reason: 'no_repos' } | { reason: 'uncovered'; repoIds: number[] };

export interface DeploySchemeSettings extends ProjectSchemeView {
  /** Своя сохранённая схема; отложенная отдаётся выключенной. null — не заводили. */
  own: DeployScheme | null;
  /** Видимый продукт, в который входит проект; null — его нет или он закрыт, ответ один. */
  parentProduct: ProductRef | null;
  /** Есть видимый продукт, но его схема проекту не подошла бы. */
  mismatch: SchemeMismatch | null;
  /** У самого продукта — видимые проекты, которые возьмут его схему, если она им подходит. */
  heirs: ProductRef[];
}

async function mismatchOf(projectId: number, productId: number): Promise<SchemeMismatch | null> {
  const stored = (await loadSchemes([productId])).get(productId);
  if (!works(stored)) return { reason: 'off' };
  const repoIds = (await reposOfProjects([projectId])).get(projectId) ?? [];
  if (!repoIds.length) return { reason: 'no_repos' };
  const missing = uncoveredRepos(stored.scheme, repoIds);
  return missing.length ? { reason: 'uncovered', repoIds: missing } : null;
}

/** Схема проекта для формы настроек. */
export async function deploySchemeSettings(projectId: number, viewer: Viewer): Promise<DeploySchemeSettings> {
  const [view, stored, products] = await Promise.all([
    deploySchemeFor(projectId, viewer), loadSchemes([projectId]).then((m) => m.get(projectId)), visibleProductsOf(viewer, [projectId]),
  ]);
  const product = products.get(projectId) ?? null;
  const isProduct = product?.id === projectId;
  const parentProduct = isProduct ? null : product;
  return {
    ...view,
    own: stored ? { ...stored.scheme, enabled: stored.scheme.enabled && !stored.useProduct } : null,
    parentProduct,
    mismatch: parentProduct ? await mismatchOf(projectId, parentProduct.id) : null,
    heirs: isProduct ? (await schemeImpact(projectId, viewer)).projects : [],
  };
}

export interface SchemeImpact {
  /** Продукт, чью схему возьмут; null — его нет, его схема выключена или он человеку закрыт. */
  product: ProductRef | null;
  /** Продукт, чью схему при переносе перестанут брать. */
  leaving: ProductRef | null;
  /** Видимые человеку проекты без своей схемы, у которых есть репозитории. */
  projects: ProductRef[];
}

/**
 * Кого затронет отметка «Сам продукт» или перенос проекта — для предупреждения до
 * сохранения. Список считается правами смотрящего и полным не называется.
 * parentId: нет — проект сам продукт; число или null — проект входит туда или никуда.
 */
export async function schemeImpact(projectId: number, viewer: Viewer, parentId?: number | null): Promise<SchemeImpact> {
  const family = await projectsOfProduct(projectId);
  const inside = parentId === undefined ? family.filter((id) => id !== projectId) : family;
  const [stored, repos, titles, products] = await Promise.all([
    loadSchemes(inside), reposOfProjects(inside), visibleProjectTitles(viewer, [...inside, projectId]),
    parentId === undefined ? new Map<number, ProductRef>() : visibleProductsOf(viewer, [projectId, parentId]),
  ]);
  const before = products.get(projectId) ?? null;
  const after = parentId === undefined ? { id: projectId, title: titles.get(projectId) ?? '' } : products.get(parentId ?? 0) ?? null;
  const theirs = await loadSchemes([before?.id, after?.id].filter((id) => id !== undefined));
  const giving = (p: ProductRef | null): ProductRef | null => (p && works(theirs.get(p.id)) ? p : null);
  const projects = inside
    .filter((id) => titles.has(id) && repos.has(id) && (stored.get(id)?.useProduct ?? true))
    .map((id) => ({ id, title: titles.get(id)! }))
    .sort((a, b) => a.title.localeCompare(b.title, 'ru'));
  return { product: giving(after), leaving: before?.id === after?.id ? null : giving(before), projects };
}

/**
 * Вернуть проект к схеме продукта: свои этапы остаются в базе. Закрытого продукта для
 * человека нет — отказ тот же, что у проекта без продукта.
 */
export async function takeProductScheme(projectId: number, viewer: Viewer): Promise<void> {
  const product = (await visibleProductsOf(viewer, [projectId])).get(projectId);
  if (!product || product.id === projectId) {
    throw Object.assign(new Error('Взять схему не у кого: проект не входит в продукт'), { status: 400 });
  }
  const mismatch = await mismatchOf(projectId, product.id);
  if (mismatch) {
    throw Object.assign(new Error(mismatch.reason === 'off' ? `У продукта «${product.title}» нет включённой схемы выкладки`
      : mismatch.reason === 'no_repos' ? 'Сначала отметьте репозитории проекта'
        : `Схема продукта «${product.title}» описывает не все репозитории проекта`), { status: 409 });
  }
  // Строки нет — проект и так берёт схему продукта.
  await pool.query(
    'UPDATE project_deploy_schemes SET use_product = true, updated_by = $3, updated_at = now() WHERE project_id = $1 AND account_id = $2',
    [projectId, await accountId(), viewer.userId]);
}

export interface DeployHint {
  repoId: number;
  environment: string;
  branch: string;
  lastAt: string | null;
}

/** Окружения, которые GitLab уже присылал по репозиториям проекта, — подсказка для формы. */
export async function seenEnvironments(projectId: number): Promise<DeployHint[]> {
  const { rows } = await pool.query<{ repo_id: string; environment: string; ref: string; last_at: Date | null }>(
    `SELECT DISTINCT ON (d.repo_id, d.environment) d.repo_id, d.environment, d.ref, d.status_changed_at AS last_at
       FROM git_deployments d
       JOIN project_repos pr ON pr.repo_id = d.repo_id AND pr.project_id = $2
      WHERE d.account_id = $1
      ORDER BY d.repo_id, d.environment, d.id DESC`,
    [await accountId(), projectId]);
  return rows.map((r) => ({
    repoId: Number(r.repo_id), environment: r.environment, branch: r.ref, lastAt: r.last_at?.toISOString() ?? null,
  }));
}

/** Репозитории проекта с основной веткой — для выбора в форме. */
export async function schemeRepos(projectId: number): Promise<Array<{ id: number; name: string; defaultBranch: string | null }>> {
  const { rows } = await pool.query<{ id: string; title: string; project_path: string; default_branch: string | null }>(
    `SELECT g.id, g.title, g.project_path, g.default_branch
       FROM project_repos pr JOIN git_repos g ON g.id = pr.repo_id AND g.account_id = $1
      WHERE pr.project_id = $2 AND pr.account_id = $1
      ORDER BY g.is_primary DESC, lower(g.project_path)`,
    [await accountId(), projectId]);
  return rows.map((r) => ({ id: Number(r.id), name: r.title || r.project_path, defaultBranch: r.default_branch }));
}

/** Сохранить схему. Право менять проект проверяет маршрут. */
export async function saveDeployScheme(projectId: number, raw: unknown, actorId: number | null): Promise<DeployScheme | null> {
  const input = normalizeDeployScheme(raw);
  const acc = await accountId();
  await tx(async (c) => {
    const project = await c.query(
      `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'project' AND r.deleted_at IS NULL
        FOR UPDATE OF r`, [projectId, acc]);
    if (!project.rowCount) throw Object.assign(new Error('Проект не найден'), { status: 404 });
    const repoIds = [...new Set(input.stages.flatMap((s) => s.targets.flatMap((t) => t.repoId ?? [])))];
    if (repoIds.length) {
      const known = await c.query(
        'SELECT 1 FROM project_repos WHERE project_id = $1 AND account_id = $2 AND repo_id = ANY($3::bigint[])', [projectId, acc, repoIds]);
      if (known.rowCount !== repoIds.length) {
        throw Object.assign(new Error('Репозиторий этапа не отмечен у проекта — сначала сохраните репозитории проекта'), { status: 400 });
      }
    }
    // Включили свою — она и действует. Правка выключенной отложенную не возвращает: кому
    // продукт закрыт, тот видит её просто выключенной и об отказе от схемы продукта не
    // решал. Кто решил, присылает useProduct: false.
    const ownOnly = (raw as { useProduct?: unknown }).useProduct === false;
    await c.query(
      `INSERT INTO project_deploy_schemes (project_id, account_id, enabled, review_on, updated_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (project_id) DO UPDATE
         SET enabled = EXCLUDED.enabled, review_on = EXCLUDED.review_on, updated_by = EXCLUDED.updated_by, updated_at = now(),
             use_product = project_deploy_schemes.use_product AND NOT EXCLUDED.enabled AND NOT $6::boolean`,
      [projectId, acc, input.enabled, input.reviewOn, actorId, ownOnly]);
    await c.query(
      'DELETE FROM project_deploy_stages WHERE project_id = $1 AND account_id = $2 AND NOT (id = ANY($3::bigint[]))',
      [projectId, acc, input.stages.flatMap((s) => s.id ?? [])]);
    for (const [position, s] of input.stages.entries()) {
      let stageId = s.id;
      if (stageId != null) {
        const kept = await c.query(
          'UPDATE project_deploy_stages SET position = $4, name = $5, kind = $6 WHERE id = $1 AND project_id = $2 AND account_id = $3',
          [stageId, projectId, acc, position, s.name, s.kind]);
        if (!kept.rowCount) {
          throw Object.assign(new Error('Схему уже изменили в другом окне — обновите страницу'), { status: 409 });
        }
        await c.query('DELETE FROM project_deploy_targets WHERE stage_id = $1 AND account_id = $2', [stageId, acc]);
      } else {
        const added = await c.query<{ id: string }>(
          `INSERT INTO project_deploy_stages (project_id, account_id, position, name, kind)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`, [projectId, acc, position, s.name, s.kind]);
        stageId = Number(added.rows[0]!.id);
      }
      await c.query(
        `INSERT INTO project_deploy_targets (stage_id, account_id, repo_id, branch, environment)
         SELECT $1::bigint, $2::bigint, t.* FROM unnest($3::bigint[], $4::text[], $5::text[]) AS t`,
        [stageId, acc, s.targets.map((t) => t.repoId), s.targets.map((t) => t.branch), s.targets.map((t) => t.environment)]);
    }
  });
  return getDeployScheme(projectId);
}
