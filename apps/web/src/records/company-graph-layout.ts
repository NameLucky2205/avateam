import type { GraphEdge, GraphNode, GraphNodeKind } from '../api';

export const GRAPH_NODE_W = 200;
export const GRAPH_NODE_H = 58;
export const GRAPH_SELF_W = 220;
export const GRAPH_SELF_H = 64;
export const GRAPH_PAD = 24;
export const GRAPH_H_GAP = 28;
export const GRAPH_V_GAP = 64;
const GRAPH_SIDE_GAP = 68;
const GRAPH_STACK_GAP = 16;
const GRAPH_ROW_GAP = 20;
const GRAPH_MAX_ROW = 3;
const GRAPH_MIN_VIEW_W = 560;

export type ExternalGraphKind = Exclude<GraphNodeKind, 'self'>;

export interface PlacedGraphNode {
  node: GraphNode;
  kind: ExternalGraphKind;
  x: number;
  y: number;
  edgeKind: string;
  edgePath: string;
  edgeMidX: number;
  edgeMidY: number;
}

export interface CompanyGraphLayout {
  viewWidth: number;
  viewHeight: number;
  selfX: number;
  selfY: number;
  placed: PlacedGraphNode[];
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

/**
 * Раскладывает узлы графа вокруг текущей записи без пересечений:
 * parent сверху, child слева, deal справа, linked снизу.
 * Холст поджимается к фактическим границам с отступом GRAPH_PAD (24 px),
 * поэтому при отсутствии родителя сверху не остаётся пустой дыры.
 */
export function layoutCompanyGraph(
  self: GraphNode,
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): CompanyGraphLayout {
  const edgeKindByNode = new Map<number, string>();
  for (const e of edges) {
    if (e.from === self.id) edgeKindByNode.set(e.to, e.kind);
    else if (e.to === self.id) edgeKindByNode.set(e.from, e.kind);
  }

  const byKind = (kind: ExternalGraphKind): GraphNode[] => nodes.filter((n) => n.kind === kind);
  const parents = byKind('parent');
  const children = byKind('child');
  const deals = byKind('deal');
  const linked = byKind('linked');

  interface RawNode { node: GraphNode; kind: ExternalGraphKind; x: number; y: number }
  const raw: RawNode[] = [];

  const placeSideColumn = (items: GraphNode[], kind: ExternalGraphKind, sign: -1 | 1): void => {
    if (!items.length) return;
    const x = sign * (GRAPH_SELF_W / 2 + GRAPH_SIDE_GAP + GRAPH_NODE_W / 2);
    const totalH = items.length * GRAPH_NODE_H + (items.length - 1) * GRAPH_STACK_GAP;
    items.forEach((node, i) => {
      const y = -totalH / 2 + GRAPH_NODE_H / 2 + i * (GRAPH_NODE_H + GRAPH_STACK_GAP);
      raw.push({ node, kind, x, y });
    });
  };

  placeSideColumn(children, 'child', -1);
  placeSideColumn(deals, 'deal', 1);

  let midTop = -GRAPH_SELF_H / 2;
  let midBottom = GRAPH_SELF_H / 2;
  for (const r of raw) {
    midTop = Math.min(midTop, r.y - GRAPH_NODE_H / 2);
    midBottom = Math.max(midBottom, r.y + GRAPH_NODE_H / 2);
  }

  const parentRows = chunk(parents, GRAPH_MAX_ROW);
  parentRows.forEach((row, rowIdx) => {
    const rowFromBottom = parentRows.length - 1 - rowIdx;
    const y = midTop - GRAPH_V_GAP - GRAPH_NODE_H / 2 - rowFromBottom * (GRAPH_NODE_H + GRAPH_ROW_GAP);
    const rowW = row.length * GRAPH_NODE_W + (row.length - 1) * GRAPH_H_GAP;
    row.forEach((node, i) => {
      const x = -rowW / 2 + GRAPH_NODE_W / 2 + i * (GRAPH_NODE_W + GRAPH_H_GAP);
      raw.push({ node, kind: 'parent', x, y });
    });
  });

  const linkedRows = chunk(linked, GRAPH_MAX_ROW);
  linkedRows.forEach((row, rowIdx) => {
    const y = midBottom + GRAPH_V_GAP + GRAPH_NODE_H / 2 + rowIdx * (GRAPH_NODE_H + GRAPH_ROW_GAP);
    const rowW = row.length * GRAPH_NODE_W + (row.length - 1) * GRAPH_H_GAP;
    row.forEach((node, i) => {
      const x = -rowW / 2 + GRAPH_NODE_W / 2 + i * (GRAPH_NODE_W + GRAPH_H_GAP);
      raw.push({ node, kind: 'linked', x, y });
    });
  });

  let minX = -GRAPH_SELF_W / 2;
  let maxX = GRAPH_SELF_W / 2;
  let minY = -GRAPH_SELF_H / 2;
  let maxY = GRAPH_SELF_H / 2;
  for (const r of raw) {
    minX = Math.min(minX, r.x - GRAPH_NODE_W / 2);
    maxX = Math.max(maxX, r.x + GRAPH_NODE_W / 2);
    minY = Math.min(minY, r.y - GRAPH_NODE_H / 2);
    maxY = Math.max(maxY, r.y + GRAPH_NODE_H / 2);
  }

  const contentW = maxX - minX;
  const contentH = maxY - minY;
  const viewWidth = Math.max(GRAPH_MIN_VIEW_W, Math.ceil(contentW + GRAPH_PAD * 2));
  const viewHeight = Math.ceil(contentH + GRAPH_PAD * 2);
  const shiftX = (viewWidth - contentW) / 2 - minX;
  const shiftY = GRAPH_PAD - minY;

  const selfX = shiftX;
  const selfY = shiftY;

  const placed: PlacedGraphNode[] = raw.map((r) => {
    const x = r.x + shiftX;
    const y = r.y + shiftY;
    const edgeKind = edgeKindByNode.get(r.node.id) ?? r.kind;
    let sx = selfX;
    let sy = selfY;
    let tx = x;
    let ty = y;
    let edgePath: string;

    if (r.kind === 'parent') {
      sy = selfY - GRAPH_SELF_H / 2;
      ty = y + GRAPH_NODE_H / 2;
      const midY = (sy + ty) / 2;
      edgePath = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${midY.toFixed(1)} ${tx.toFixed(1)} ${midY.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    } else if (r.kind === 'linked') {
      sy = selfY + GRAPH_SELF_H / 2;
      ty = y - GRAPH_NODE_H / 2;
      const midY = (sy + ty) / 2;
      edgePath = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${midY.toFixed(1)} ${tx.toFixed(1)} ${midY.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    } else if (r.kind === 'child') {
      sx = selfX - GRAPH_SELF_W / 2;
      tx = x + GRAPH_NODE_W / 2;
      const midX = (sx + tx) / 2;
      edgePath = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${midX.toFixed(1)} ${sy.toFixed(1)} ${midX.toFixed(1)} ${ty.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    } else {
      sx = selfX + GRAPH_SELF_W / 2;
      tx = x - GRAPH_NODE_W / 2;
      const midX = (sx + tx) / 2;
      edgePath = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${midX.toFixed(1)} ${sy.toFixed(1)} ${midX.toFixed(1)} ${ty.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    }

    return {
      node: r.node,
      kind: r.kind,
      x,
      y,
      edgeKind,
      edgePath,
      edgeMidX: (sx + tx) / 2,
      edgeMidY: (sy + ty) / 2,
    };
  });

  return { viewWidth, viewHeight, selfX, selfY, placed };
}
