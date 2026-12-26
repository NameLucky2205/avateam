/**
 * Продукт — общий переключатель раздела «Разработка» (макет Б1, метка 12).
 *
 * Команда ведёт несколько продуктов сразу. Продукт — только проект верхнего уровня
 * с отметкой «Сам продукт» (GitLab #386, #423). Остальные верхние проекты (кроме
 * внешних) собираются под одним пунктом «Без продукта», чтобы их тоже можно было
 * выбрать, а число продуктов совпадало на всех экранах раздела. Выбранный
 * продукт сужает доску, входящие, проекты, роадмап, отчёты и вики до него и
 * всего, что в него входит. Отдельной сущности «продукт» нет: это тот же
 * проект (`project_code`), поэтому ничего не переносится и не теряется.
 */
import type { ProjectKind } from '../api/boards';

export interface ScopeProject { id: number; name: string; parentId: number | null; kind: ProjectKind | null; isProduct?: boolean }
/** Все продукты · один продукт · внешние проекты · остальные проекты без продукта. */
export type ProductScope = 'all' | 'external' | 'unsorted' | number;

export interface ProductStrip {
  products: Array<{ id: number; name: string; projects: number }>;
  /** Внешние проекты верхнего уровня: чужие разработки, работы для заказчика. */
  external: number;
  /** Прочие проекты верхнего уровня вне продуктов (без отметки «Сам продукт» и не внешние). */
  unsorted: number;
}

interface ScopeGroup {
  projectId: number | null; title: string; parentId?: number | null; kind?: ProjectKind | null;
  isProduct?: boolean; product?: { id: number; title: string } | null;
}
/**
 * Проекты раздела для отбора. Список собран из досок, поэтому продукта без досок в нём
 * нет: добавляем его самого, чтобы его проекты не выглядели отдельными.
 */
export function scopeProjectsOf(groups: readonly ScopeGroup[]): ScopeProject[] {
  const own = groups.filter((g): g is ScopeGroup & { projectId: number } => g.projectId != null);
  const ids = new Set(own.map((g) => g.projectId));
  const missing = new Map<number, ScopeProject>();
  const projects = own.map((g): ScopeProject => {
    const parentId = g.parentId ?? null;
    const product = g.product && !ids.has(g.product.id) ? g.product : null;
    if (product) missing.set(product.id, { id: product.id, name: product.title, parentId: null, kind: null, isProduct: true });
    return {
      id: g.projectId, name: g.title, kind: g.kind ?? null, isProduct: g.isProduct === true,
      parentId: product && (parentId === null || !ids.has(parentId)) ? product.id : parentId,
    };
  });
  return [...projects, ...missing.values()];
}

/** Проект верхнего уровня: без родителя или с родителем, которого в списке нет (скрыт от человека). */
function roots(projects: readonly ScopeProject[]): ScopeProject[] {
  const ids = new Set(projects.map((p) => p.id));
  return projects.filter((p) => p.parentId == null || !ids.has(p.parentId));
}

/** Сам проект и всё, что в него входит на любой глубине. Цикл в данных не зацикливает. */
function family(projects: readonly ScopeProject[], rootId: number): Set<number> {
  const out = new Set<number>([rootId]);
  for (let grown = true; grown;) {
    grown = false;
    for (const p of projects) {
      if (p.parentId != null && out.has(p.parentId) && !out.has(p.id)) { out.add(p.id); grown = true; }
    }
  }
  return out;
}

function rootGroup(root: ScopeProject): 'product' | 'external' | 'unsorted' {
  if (root.isProduct) return 'product';
  if (root.kind === 'external') return 'external';
  return 'unsorted';
}

export function productStrip(projects: readonly ScopeProject[]): ProductStrip {
  const strip: ProductStrip = { products: [], external: 0, unsorted: 0 };
  for (const root of roots(projects)) {
    const group = rootGroup(root);
    if (group === 'product') strip.products.push({ id: root.id, name: root.name, projects: family(projects, root.id).size });
    else strip[group] += 1;
  }
  return strip;
}

/** Проекты выбранной области; null — область «все продукты», ничего не сужается. */
export function scopeProjectIds(projects: readonly ScopeProject[], scope: ProductScope): Set<number> | null {
  if (scope === 'all') return null;
  if (typeof scope === 'number') return projects.some((p) => p.id === scope) ? family(projects, scope) : null;
  const out = new Set<number>();
  for (const root of roots(projects)) {
    if (rootGroup(root) === scope) for (const id of family(projects, root.id)) out.add(id);
  }
  return out;
}

/** Сохранённый выбор: продукт мог быть удалён или скрыт — тогда «все продукты». */
export function restoreProductScope(raw: string | null, projects: readonly ScopeProject[]): ProductScope {
  if (raw === 'external' || raw === 'unsorted') return raw;
  const id = Number(raw);
  return raw && Number.isSafeInteger(id) && productStrip(projects).products.some((p) => p.id === id) ? id : 'all';
}

export function inScope<T>(items: readonly T[], ids: Set<number> | null, projectOf: (item: T) => number | null | undefined): T[] {
  if (!ids) return [...items];
  return items.filter((item) => { const id = projectOf(item); return id != null && ids.has(Number(id)); });
}
