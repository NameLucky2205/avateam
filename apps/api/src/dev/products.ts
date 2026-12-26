// Продукт над проектами: чей проект, кто входит в продукт и готов ли он (GitLab #386).
//
// Продукт — проект верхнего уровня с отметкой «сам продукт» (project_code.is_product_root).
// Продукт проекта — верх его цепочки «в составе», если верх отмечен. Доступа эта
// связь не даёт: показывать продукт человеку можно только через visibleProduct*.
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import { RELEASE_OPEN_SQL } from './backlog-sql.js';
import { visibleProjectTitles } from './visible-projects.js';

/** Глубина цепочки «в составе» — та же, что у проверки на круг в project-code.ts. */
const MAX_DEPTH = 50;

/** Продукт $2 и всё, что в него вложено. */
const FAMILY_CTE = `family(id, depth) AS (
       SELECT $2::bigint, 0
       UNION ALL
       SELECT pc.project_id, family.depth + 1
         FROM family JOIN project_code pc ON pc.parent_project_id = family.id AND pc.account_id = $1
         JOIN records r ON r.id = pc.project_id AND r.deleted_at IS NULL
        WHERE family.depth < ${MAX_DEPTH}
     )`;

export interface ProductRef { id: number; title: string }

/** Продукты проектов: проект → продукт. Сам продукт относится к себе. Без проверки прав. */
export async function productsOfProjects(ids: Iterable<number | null | undefined>, db: Db = pool): Promise<Map<number, number>> {
  const wanted = [...new Set(ids)].filter((id): id is number => id != null);
  if (!wanted.length) return new Map();
  const { rows } = await db.query<{ seed: string; id: string }>(
    `WITH RECURSIVE up(seed, id, depth) AS (
       SELECT p, p, 0 FROM unnest($2::bigint[]) p
       UNION ALL
       SELECT up.seed, pc.parent_project_id, up.depth + 1
         FROM up JOIN project_code pc ON pc.project_id = up.id AND pc.account_id = $1
        WHERE pc.parent_project_id IS NOT NULL AND up.depth < ${MAX_DEPTH}
     )
     SELECT up.seed, up.id
       FROM up
       JOIN project_code pc ON pc.project_id = up.id AND pc.account_id = $1 AND pc.is_product_root
       JOIN records r ON r.id = up.id AND r.deleted_at IS NULL`,
    [await accountId(), wanted]);
  return new Map(rows.map((r) => [Number(r.seed), Number(r.id)]));
}

/** Продукты проектов, которые человек видит. Закрытого продукта в ответе нет. */
export async function visibleProductsOf(viewer: Viewer, ids: Iterable<number | null | undefined>): Promise<Map<number, ProductRef>> {
  const products = await productsOfProjects(ids);
  const titles = await visibleProjectTitles(viewer, products.values());
  const out = new Map<number, ProductRef>();
  for (const [projectId, id] of products) {
    const title = titles.get(id);
    if (title !== undefined) out.set(projectId, { id, title });
  }
  return out;
}

/**
 * Чего не хватает, чтобы проект был продуктом и выпускал релизы. Правила здесь и
 * только здесь: их спрашивают отметка, создание релиза и строка «У продукта не хватает».
 *   — владелец: активный сотрудник-«Ответственный» записи проекта;
 *   — включённая схема выкладки с этапами, если код ведётся у продукта или у вложенного.
 */
export async function productGaps(productId: number, db: Db = pool): Promise<string[]> {
  const { rows } = await db.query<{ hasOwner: boolean; hasCode: boolean; hasScheme: boolean }>(
    `WITH RECURSIVE ${FAMILY_CTE}
     SELECT EXISTS (SELECT 1 FROM record_assignees a JOIN users u ON u.id = a.user_id
                     WHERE a.record_id = $2 AND a.role = 'assignee' AND u.account_id = $1
                       AND u.status = 'active' AND u.is_staff) AS "hasOwner",
            EXISTS (SELECT 1 FROM project_code pc
                     WHERE pc.account_id = $1 AND pc.project_id IN (SELECT id FROM family)
                       AND pc.code_mode IN ('gitlab', 'external')) AS "hasCode",
            EXISTS (SELECT 1 FROM project_deploy_schemes s JOIN project_deploy_stages st ON st.project_id = s.project_id
                     WHERE s.account_id = $1 AND s.project_id = $2 AND s.enabled AND NOT s.use_product) AS "hasScheme"`,
    [await accountId(), productId]);
  const row = rows[0];
  return [
    ...(row?.hasOwner ? [] : ['ответственный']),
    ...(row?.hasCode && !row.hasScheme ? ['включённая схема выкладки'] : []),
  ];
}

/** Сам продукт и все проекты в его составе. Без проверки прав. */
export async function projectsOfProduct(productId: number): Promise<number[]> {
  const { rows } = await pool.query<{ id: string }>(
    `WITH RECURSIVE ${FAMILY_CTE} SELECT DISTINCT id FROM family`, [await accountId(), productId]);
  return rows.map((r) => Number(r.id));
}

/** То же для нескольких продуктов одним запросом: продукт → его проекты. */
export async function projectsOfProducts(productIds: readonly number[]): Promise<Map<number, number[]>> {
  const out = new Map<number, number[]>(productIds.map((id) => [id, []]));
  if (!out.size) return out;
  const { rows } = await pool.query<{ seed: string; id: string }>(
    `WITH RECURSIVE family(seed, id, depth) AS (
       SELECT p, p, 0 FROM unnest($2::bigint[]) p
       UNION ALL
       SELECT family.seed, pc.project_id, family.depth + 1
         FROM family JOIN project_code pc ON pc.parent_project_id = family.id AND pc.account_id = $1
         JOIN records r ON r.id = pc.project_id AND r.deleted_at IS NULL
        WHERE family.depth < ${MAX_DEPTH}
     )
     SELECT DISTINCT seed, id FROM family`, [await accountId(), [...out.keys()]]);
  for (const row of rows) out.get(Number(row.seed))!.push(Number(row.id));
  return out;
}

/** Сколько незакрытых релизов у продукта. */
export async function openReleaseCount(productId: number, db: Db = pool): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM dev_releases rel JOIN boards b ON b.id = rel.board_id
      WHERE rel.account_id = $1 AND b.project_id = $2 AND ${RELEASE_OPEN_SQL}`, [await accountId(), productId]);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Держит записи продуктов этих досок до конца транзакции. Снятие отметки «Сам продукт»
 * берёт ту же запись, поэтому релиз не появится и не вернётся, пока отметку снимают.
 */
export async function holdProductsOfBoards(db: Db, boardIds: readonly number[]): Promise<void> {
  await db.query(
    `SELECT r.id FROM records r
      WHERE r.account_id = $1 AND r.id IN (SELECT b.project_id FROM boards b WHERE b.account_id = $1 AND b.id = ANY($2::bigint[]))
      ORDER BY r.id FOR SHARE`, [await accountId(), [...boardIds]]);
}
