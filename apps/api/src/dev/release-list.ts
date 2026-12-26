// Список релизов для экрана «Релизы» (GitLab #392): что в работе, что впереди и что выпущено.
// Доли и прогноз — правами смотрящего, как и в карточке: хранить их для других нельзя.
import { pool } from '../db.js';
import type { Viewer } from '../records.js';
import { productsForRelease, type ReleaseProduct } from './release-build.js';
import { forecastReleases, type ReleaseForecast } from './release-forecast.js';
import { releaseMissing, releaseRowsOf, releaseState, type ReleaseState } from './release-passport.js';
import { readReleases, type ProductRelease } from './product-releases.js';
import { productGaps, visibleProductsOf, type ProductRef } from './products.js';
import { visibleProjectsAmong } from './visible-projects.js';

export interface ReleaseListItem extends Omit<ProductRelease, 'projects'> {
  state: ReleaseState;
  startedAt: string | null;
  releasedAt: string | null;
  ownerName: string | null;
  /** Только у релиза в работе. */
  forecast: ReleaseForecast | null;
}
export interface ReleaseList {
  /** Продукт проекта, чьи это релизы; null — все продукты или проект ни в какой не входит. */
  product: ProductRef | null;
  items: ReleaseListItem[];
  /** Где человек вправе завести релиз. */
  creatable: ReleaseProduct[];
}

const iso = (at: Date | null): string | null => (at ? new Date(at).toISOString() : null);

/** projectId — релизы продукта, в который входит проект; null — всех видимых продуктов. */
export async function readReleaseList(viewer: Viewer, projectId: number | null): Promise<ReleaseList> {
  let product: ProductRef | null = null;
  if (projectId !== null) {
    // Невидимый проект не должен выдать, в какой продукт он входит.
    if ((await visibleProjectsAmong(viewer, [projectId])).size) product = (await visibleProductsOf(viewer, [projectId])).get(projectId) ?? null;
    if (!product) return { product: null, items: [], creatable: [] };
  }
  const releases = await readReleases(viewer, product ? { productIds: [product.id] } : 'all');
  const rows = await releaseRowsOf(pool, releases.map((r) => r.boardId));
  // Пробелы продукта нужны, только чтобы отличить черновик от готового к запуску.
  const waiting = new Set(releases.filter((r) => !r.closedAt && !rows.get(r.boardId)?.startedAt).map((r) => r.productId));
  const gaps = new Map(await Promise.all([...waiting].map(async (id) => [id, await productGaps(id)] as const)));
  const items = releases.flatMap(({ projects: _projects, ...release }): ReleaseListItem[] => {
    const row = rows.get(release.boardId);
    if (!row) return [];
    return [{
      ...release, state: releaseState({ ...row, closedAt: release.closedAt }, releaseMissing(row, gaps.get(release.productId) ?? [])),
      startedAt: iso(row.startedAt), releasedAt: iso(row.releasedAt), ownerName: row.ownerName, forecast: null,
    }];
  });
  const [forecasts, creatable] = await Promise.all([
    forecastReleases(viewer, items.filter((r) => r.state === 'active')), productsForRelease(viewer, product?.id ?? null),
  ]);
  return { product, creatable, items: items.map((r) => ({ ...r, forecast: forecasts.get(r.id) ?? null })) };
}
