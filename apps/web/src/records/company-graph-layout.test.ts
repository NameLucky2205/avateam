import { describe, expect, it } from 'vitest';
import type { GraphNode } from '../api';
import {
  GRAPH_H_GAP, GRAPH_NODE_H, GRAPH_NODE_W, GRAPH_PAD, GRAPH_SELF_H, GRAPH_SELF_W,
  layoutCompanyGraph,
} from './company-graph-layout';

const makeNode = (id: number, kind: GraphNode['kind'], objectTypeKey = 'task'): GraphNode => ({
  id,
  title: `Запись ${id}`,
  objectTypeKey,
  statusName: 'В работе',
  kind,
});

interface Box { x1: number; y1: number; x2: number; y2: number }
function overlaps(a: Box, b: Box): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

describe('layoutCompanyGraph — компактная раскладка без наложений и верхней пустоты', () => {
  it('без родительского узла начинает схему с отступом 24 px сверху и разводит нижние узлы минимум на 24 px', () => {
    const self = makeNode(1, 'self', 'contract');
    const linked = [makeNode(2, 'linked'), makeNode(3, 'linked'), makeNode(4, 'linked')];
    const layout = layoutCompanyGraph(self, [self, ...linked], [
      { from: 1, to: 2, kind: 'rel' },
      { from: 1, to: 3, kind: 'rel' },
      { from: 1, to: 4, kind: 'rel' },
    ]);

    // Нет пустой дыры сверху: верхняя граница self-узла ровно на GRAPH_PAD (24 px).
    expect(layout.selfY - GRAPH_SELF_H / 2).toBe(GRAPH_PAD);
    expect(layout.viewHeight).toBeLessThan(260);

    // Соседние нижние задачи не перекрываются и имеют зазор >= 24 px.
    const sorted = [...layout.placed].sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i += 1) {
      const gap = (sorted[i]!.x - GRAPH_NODE_W / 2) - (sorted[i - 1]!.x + GRAPH_NODE_W / 2);
      expect(gap).toBeGreaterThanOrEqual(24);
      expect(gap).toBe(GRAPH_H_GAP);
    }
  });

  it('при всех четырёх направлениях и множестве узлов ни одна пара прямоугольников не пересекается', () => {
    const self = makeNode(1, 'self', 'counterparty');
    const nodes: GraphNode[] = [
      self,
      makeNode(10, 'parent', 'company'),
      makeNode(11, 'parent', 'company'),
      makeNode(20, 'child', 'contact'),
      makeNode(21, 'child', 'contact'),
      makeNode(22, 'child', 'contact'),
      makeNode(30, 'deal', 'deal'),
      makeNode(31, 'deal', 'deal'),
      makeNode(40, 'linked', 'task'),
      makeNode(41, 'linked', 'task'),
      makeNode(42, 'linked', 'task'),
      makeNode(43, 'linked', 'task'),
      makeNode(44, 'linked', 'task'),
    ];
    const layout = layoutCompanyGraph(self, nodes, []);

    const boxes: Box[] = [
      {
        x1: layout.selfX - GRAPH_SELF_W / 2,
        y1: layout.selfY - GRAPH_SELF_H / 2,
        x2: layout.selfX + GRAPH_SELF_W / 2,
        y2: layout.selfY + GRAPH_SELF_H / 2,
      },
      ...layout.placed.map((p) => ({
        x1: p.x - GRAPH_NODE_W / 2,
        y1: p.y - GRAPH_NODE_H / 2,
        x2: p.x + GRAPH_NODE_W / 2,
        y2: p.y + GRAPH_NODE_H / 2,
      })),
    ];

    for (const box of boxes) {
      expect(box.x1).toBeGreaterThanOrEqual(GRAPH_PAD);
      expect(box.y1).toBeGreaterThanOrEqual(GRAPH_PAD);
      expect(box.x2).toBeLessThanOrEqual(layout.viewWidth - GRAPH_PAD);
      expect(box.y2).toBeLessThanOrEqual(layout.viewHeight - GRAPH_PAD);
    }

    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(overlaps(boxes[i]!, boxes[j]!), `box ${i} overlaps ${j}`).toBe(false);
      }
    }
  });
});
