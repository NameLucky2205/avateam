import { t } from '@/i18n';
// Дерево вики с папками (багрепорты №10/№11) — чистая логика без Vue.
//
// Папка — узел kind='folder', контейнер для страниц и других папок любой
// глубины. Всё, что здесь, работает над плоским списком узлов с parentId:
// раскладка в строки для списка, потомки/предки, правила перетаскивания.
// Данные могут быть «битыми» (пропавший родитель, кольцо a→b→a после гонки
// правок) — ни один обход не должен ни зависнуть, ни потерять узел.

export type WikiKind = 'page' | 'folder';

export interface WikiNode {
  id: number;
  title: string;
  parentId: number | null;
  kind: WikiKind;
  position: number;
}

export interface WikiRow<T extends WikiNode = WikiNode> {
  node: T;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

/** Глубже этого отступ в списке не растёт — сама вложенность остаётся любой. */
export const MAX_INDENT_DEPTH = 6;

/**
 * Порядок соседей — тот, что задали руками (position), при равенстве — id.
 *
 * Раньше папки всегда шли первыми. С тех пор как статьи переставляют между
 * соседями (жучок №80), это правило переставляло бы их обратно: статья,
 * поднятая выше папки, тут же съезжала бы под неё. Порядок, который люди видели,
 * миграция 0137 записала в position.
 */
export function sortWikiSiblings<T extends WikiNode>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => a.position - b.position || a.id - b.id);
}

function childrenByParent<T extends WikiNode>(nodes: readonly T[]): Map<number | null, T[]> {
  const known = new Set(nodes.map((n) => n.id));
  const grouped = new Map<number | null, T[]>();
  for (const n of nodes) {
    // Пропавший родитель — узел показываем в корне, а не теряем.
    const key = n.parentId != null && known.has(n.parentId) ? n.parentId : null;
    grouped.set(key, [...(grouped.get(key) ?? []), n]);
  }
  return new Map([...grouped].map(([k, list]) => [k, sortWikiSiblings(list)]));
}

/** Строки списка: обход в глубину, свёрнутые ветки пропускаются. */
export function buildWikiRows<T extends WikiNode>(
  nodes: readonly T[], collapsed: ReadonlySet<number>
): WikiRow<T>[] {
  const children = childrenByParent(nodes);
  const visited = new Set<number>();
  const out: WikiRow<T>[] = [];

  // Обходим ветку без вывода: свёрнутая папка прячет потомков, но они всё
  // равно «посещены» — иначе их поднимет наверх проход по недостижимым.
  const visit = (n: T, depth: number, shown: boolean): void => {
    visited.add(n.id);
    const kids = children.get(n.id) ?? [];
    const expanded = kids.length > 0 && !collapsed.has(n.id);
    if (shown) {
      out.push({ node: n, depth: Math.min(depth, MAX_INDENT_DEPTH), hasChildren: kids.length > 0, expanded });
    }
    for (const kid of kids) if (!visited.has(kid.id)) visit(kid, depth + 1, shown && expanded);
  };

  for (const n of children.get(null) ?? []) if (!visited.has(n.id)) visit(n, 0, true);
  // Кольцо в данных из корня недостижимо — вытаскиваем его как корневое.
  for (const n of sortWikiSiblings(nodes)) if (!visited.has(n.id)) visit(n, 0, true);
  return out;
}

/** Все потомки узла — их нельзя предлагать ему в родители. */
export function descendantIds(nodes: readonly WikiNode[], id: number): Set<number> {
  const out = new Set<number>();
  const queue = [id];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const n of nodes) {
      if (n.parentId === current && n.id !== id && !out.has(n.id)) {
        out.add(n.id);
        queue.push(n.id);
      }
    }
  }
  return out;
}

/** Предки от корня к родителю, без самого узла. */
export function ancestorsOf<T extends WikiNode>(nodes: readonly T[], id: number): T[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set<number>([id]);
  const chain: T[] = [];
  let cursor = byId.get(id)?.parentId ?? null;
  while (cursor != null && !seen.has(cursor)) {
    const parent = byId.get(cursor);
    if (!parent) break;
    seen.add(cursor);
    chain.push(parent);
    cursor = parent.parentId;
  }
  return chain.reverse();
}

/** Набор свёрнутых узлов без предков данного — чтобы узел стал виден. */
export function revealPath(
  nodes: readonly WikiNode[], id: number, collapsed: ReadonlySet<number>
): Set<number> {
  const ancestors = new Set(ancestorsOf(nodes, id).map((n) => n.id));
  return new Set([...collapsed].filter((x) => !ancestors.has(x)));
}

// ── перенос с местом среди соседей (жучок №80) ──
//
// Было: строку дерева можно было только «бросить внутрь» другой статьи, и
// поднять подстатью выше получалось лишь через полоску «в корень» в самом низу.
// Стало: у строки три зоны — над ней, на ней и под ней, — а в меню статьи есть
// те же переносы без мыши.

/** Куда относительно строки отпускают узел: перед ней, внутрь или после. */
export type WikiDropZone = 'before' | 'inside' | 'after';

/** Куда встаёт узел: родитель (null — верхний уровень) и сосед, перед кем (null — в конец). */
export interface WikiPlacement {
  parentId: number | null;
  beforeId: number | null;
}

/** Доля высоты строки сверху и снизу, где узел встаёт между строк, а не внутрь. */
export const DROP_EDGE_SHARE = 0.25;

/** Зона по положению курсора внутри строки высотой height. */
export function dropZoneAt(offsetY: number, height: number): WikiDropZone {
  if (height <= 0) return 'inside';
  const share = offsetY / height;
  if (share < DROP_EDGE_SHARE) return 'before';
  if (share > 1 - DROP_EDGE_SHARE) return 'after';
  return 'inside';
}

/** Родитель, как его видит дерево: пропавший родитель — значит верхний уровень. */
function effectiveParent(nodes: readonly WikiNode[], n: WikiNode): number | null {
  return n.parentId != null && nodes.some((x) => x.id === n.parentId) ? n.parentId : null;
}

/** Соседи под родителем в порядке дерева. */
export function siblingsOf<T extends WikiNode>(nodes: readonly T[], parentId: number | null): T[] {
  return sortWikiSiblings(nodes.filter((n) => effectiveParent(nodes, n) === parentId));
}

/** Перенос ничего не меняет: узел уже под этим родителем и уже перед этим соседом. */
function isNoop(nodes: readonly WikiNode[], drag: WikiNode, to: WikiPlacement): boolean {
  if (effectiveParent(nodes, drag) !== to.parentId) return false;
  const sibs = siblingsOf(nodes, to.parentId);
  const next = sibs[sibs.findIndex((n) => n.id === drag.id) + 1];
  return to.beforeId === drag.id || (next?.id ?? null) === to.beforeId;
}

/**
 * Проверка и упаковка переноса: null — нельзя или незачем. Нельзя — в себя и
 * в своего потомка: ветка оторвалась бы в кольцо и пропала из дерева.
 */
function placement(nodes: readonly WikiNode[], drag: WikiNode, to: WikiPlacement): WikiPlacement | null {
  if (to.parentId === drag.id) return null;
  if (to.parentId != null && descendantIds(nodes, drag.id).has(to.parentId)) return null;
  return isNoop(nodes, drag, to) ? null : to;
}

/**
 * Куда встанет узел, если отпустить его на строку target в зоне zone.
 *
 * «Под» раскрытой строкой с детьми — это над её первым ребёнком: линия
 * рисуется именно там, и узел становится первым в ветке, а не уезжает за всю
 * ветку вниз.
 */
export function planWikiDrop(
  nodes: readonly WikiNode[], dragId: number, targetId: number, zone: WikiDropZone,
  targetExpanded = false
): WikiPlacement | null {
  const drag = nodes.find((n) => n.id === dragId);
  const target = nodes.find((n) => n.id === targetId);
  if (!drag || !target || dragId === targetId) return null;

  if (zone === 'inside') return placement(nodes, drag, { parentId: target.id, beforeId: null });

  const firstKid = siblingsOf(nodes, target.id).find((n) => n.id !== drag.id);
  if (zone === 'after' && targetExpanded && firstKid) {
    return placement(nodes, drag, { parentId: target.id, beforeId: firstKid.id });
  }

  const parentId = effectiveParent(nodes, target);
  if (zone === 'before') return placement(nodes, drag, { parentId, beforeId: target.id });
  const sibs = siblingsOf(nodes, parentId).filter((n) => n.id !== drag.id);
  const next = sibs[sibs.findIndex((n) => n.id === target.id) + 1];
  return placement(nodes, drag, { parentId, beforeId: next?.id ?? null });
}

/** В конец верхнего уровня — полоска внизу дерева. */
export function planWikiToRoot(nodes: readonly WikiNode[], dragId: number): WikiPlacement | null {
  const drag = nodes.find((n) => n.id === dragId);
  return drag ? placement(nodes, drag, { parentId: null, beforeId: null }) : null;
}

/**
 * «Переместить уровнем выше»: узел встаёт сразу после своего бывшего родителя.
 * Не в конец уровня — иначе подстатья из начала длинного списка уезжала бы
 * в самый низ, и её приходилось бы искать.
 */
export function planWikiLevelUp(nodes: readonly WikiNode[], id: number): WikiPlacement | null {
  const node = nodes.find((n) => n.id === id);
  if (!node) return null;
  const parentId = effectiveParent(nodes, node);
  const parent = nodes.find((n) => n.id === parentId);
  if (!parent) return null;
  const grand = effectiveParent(nodes, parent);
  const sibs = siblingsOf(nodes, grand);
  const next = sibs[sibs.findIndex((n) => n.id === parent.id) + 1];
  return placement(nodes, node, { parentId: grand, beforeId: next?.id ?? null });
}

/** «Выше/ниже среди соседей»: шаг на одну позицию в своей ветке. */
export function planWikiShift(
  nodes: readonly WikiNode[], id: number, dir: 'up' | 'down'
): WikiPlacement | null {
  const node = nodes.find((n) => n.id === id);
  if (!node) return null;
  const parentId = effectiveParent(nodes, node);
  const sibs = siblingsOf(nodes, parentId);
  const at = sibs.findIndex((n) => n.id === id);
  if (dir === 'up') {
    const prev = at > 0 ? sibs[at - 1] : undefined;
    return prev ? placement(nodes, node, { parentId, beforeId: prev.id }) : null;
  }
  if (at < 0 || at >= sibs.length - 1) return null;
  return placement(nodes, node, { parentId, beforeId: sibs[at + 2]?.id ?? null });
}

/**
 * Родитель по умолчанию для кнопок «Папка» / «Страница» в шапке дерева (GitLab #324):
 * если открыта папка — внутри неё; если страница — в её текущей папке/разделе;
 * если корень или узел исчез — null (корень).
 */
export function resolveCreateParentId(nodes: readonly WikiNode[], selectedId: number | null): number | null {
  if (selectedId == null) return null;
  const selected = nodes.find((n) => n.id === selectedId);
  if (!selected) return null;
  if (selected.kind === 'folder') return selected.id;
  return effectiveParent(nodes, selected);
}

/** Полный путь места создания узла: «в «Вики / Раздел / Папка»» или «в «Вики»». */
export function formatWikiLocation(
  nodes: readonly WikiNode[], parentId: number | null, rootLabel: string,
): string {
  if (parentId == null) return t('в «{v0}»', { v0: rootLabel });
  const parent = nodes.find((n) => n.id === parentId);
  if (!parent) return t('в «{v0}»', { v0: rootLabel });
  const parts = [rootLabel, ...ancestorsOf(nodes, parentId).map((n) => n.title), parent.title];
  return t('в «{v0}»', { v0: parts.join(' / ') });
}
