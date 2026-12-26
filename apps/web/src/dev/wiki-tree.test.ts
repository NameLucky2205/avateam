import { describe, it, expect } from 'vitest';

import {
  buildWikiRows, descendantIds, ancestorsOf, revealPath, sortWikiSiblings, dropZoneAt,
  planWikiDrop, planWikiToRoot, planWikiLevelUp, planWikiShift,
  resolveCreateParentId, formatWikiLocation, type WikiNode,
} from './wiki-tree';

/**
 * Дерево вики с папками (багрепорты №10/№11).
 *
 * Папка — узел kind='folder'; страницы и папки вкладываются в папки любой
 * глубины. Ниже — чистая логика дерева: порядок строк, сворачивание веток,
 * защита от циклов и правила «куда можно перетащить».
 */
const node = (over: Partial<WikiNode> & { id: number }): WikiNode => ({
  title: `узел ${over.id}`,
  parentId: null,
  kind: 'page',
  position: over.id,
  ...over,
});

//  Платформа (папка 1)
//  ├── Разработка (папка 2)
//  │   └── Стандарты кода (стр. 4)
//  └── Как мы работаем (стр. 3)
//  Доступы (стр. 5)
const TREE: WikiNode[] = [
  node({ id: 5, title: 'Доступы' }),
  node({ id: 3, title: 'Как мы работаем', parentId: 1 }),
  node({ id: 4, title: 'Стандарты кода', parentId: 2 }),
  node({ id: 1, title: 'Платформа', kind: 'folder' }),
  node({ id: 2, title: 'Разработка', kind: 'folder', parentId: 1 }),
];

const ids = (rows: ReturnType<typeof buildWikiRows>): number[] => rows.map((r) => r.node.id);

describe('buildWikiRows', () => {
  it('раскладывает дерево в глубину по порядку соседей', () => {
    const rows = buildWikiRows(TREE, new Set());

    expect(ids(rows)).toEqual([1, 2, 4, 3, 5]);
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 2, 1, 0]);
  });

  it('отмечает, у кого есть дети и раскрыт ли узел', () => {
    const rows = buildWikiRows(TREE, new Set([2]));
    const byId = Object.fromEntries(rows.map((r) => [r.node.id, r]));

    expect(byId[1]).toMatchObject({ hasChildren: true, expanded: true });
    expect(byId[2]).toMatchObject({ hasChildren: true, expanded: false });
    expect(byId[5]).toMatchObject({ hasChildren: false, expanded: false });
  });

  it('свёрнутая папка прячет всю свою ветку', () => {
    const rows = buildWikiRows(TREE, new Set([1]));

    expect(ids(rows)).toEqual([1, 5]);
  });

  it('сирота без родителя показывается в корне, а не пропадает', () => {
    const rows = buildWikiRows([...TREE, node({ id: 9, title: 'сирота', parentId: 777 })], new Set());

    expect(ids(rows)).toContain(9);
    expect(rows.find((r) => r.node.id === 9)?.depth).toBe(0);
  });

  it('цикл в данных не вешает обход и не теряет узлы', () => {
    const cyclic = [node({ id: 1, parentId: 2, kind: 'folder' }), node({ id: 2, parentId: 1, kind: 'folder' })];

    const rows = buildWikiRows(cyclic, new Set());

    expect(ids(rows).sort()).toEqual([1, 2]);
  });
});

describe('descendantIds', () => {
  it('собирает всех потомков рекурсивно', () => {
    expect([...descendantIds(TREE, 1)].sort()).toEqual([2, 3, 4]);
    expect([...descendantIds(TREE, 5)]).toEqual([]);
  });

  it('не зацикливается на кольце', () => {
    const cyclic = [node({ id: 1, parentId: 2 }), node({ id: 2, parentId: 1 })];

    expect([...descendantIds(cyclic, 1)]).toEqual([2]);
  });
});

describe('ancestorsOf', () => {
  it('идёт от корня к родителю, без самого узла', () => {
    expect(ancestorsOf(TREE, 4).map((n) => n.id)).toEqual([1, 2]);
    expect(ancestorsOf(TREE, 5)).toEqual([]);
  });

  it('обрывает цепочку на пропавшем родителе и на кольце', () => {
    expect(ancestorsOf([...TREE, node({ id: 9, parentId: 777 })], 9)).toEqual([]);
    const cyclic = [node({ id: 1, parentId: 2 }), node({ id: 2, parentId: 1 })];
    expect(ancestorsOf(cyclic, 1).map((n) => n.id)).toEqual([2]);
  });
});

describe('sortWikiSiblings', () => {
  // Жучок №80: статью поднимают выше папки руками, и правило «папки первыми»
  // переставляло бы её обратно. Порядок — только position.
  it('держит порядок, заданный руками, даже если статья выше папки', () => {
    const list = [node({ id: 1, kind: 'folder', position: 2 }), node({ id: 2, position: 1 })];

    expect(sortWikiSiblings(list).map((n) => n.id)).toEqual([2, 1]);
  });

  it('при равной позиции — по id: импорт из Weeek приехал с position = 0', () => {
    const list = [node({ id: 7, position: 0 }), node({ id: 3, position: 0 })];

    expect(sortWikiSiblings(list).map((n) => n.id)).toEqual([3, 7]);
  });
});

describe('dropZoneAt', () => {
  it('верхняя четверть — перед строкой, нижняя — после, середина — внутрь', () => {
    expect(dropZoneAt(2, 28)).toBe('before');
    expect(dropZoneAt(14, 28)).toBe('inside');
    expect(dropZoneAt(26, 28)).toBe('after');
  });

  it('строка нулевой высоты не делит на ноль', () => {
    expect(dropZoneAt(0, 0)).toBe('inside');
  });
});

describe('planWikiDrop: внутрь', () => {
  // Раньше вкладывать разрешалось только в папку. База знаний из Weeek — это
  // статьи внутри статей, и запрет означал бы, что готовую ветку не перетащить.
  it('вкладывать можно и в папку, и в статью — в конец её детей', () => {
    expect(planWikiDrop(TREE, 5, 1, 'inside')).toEqual({ parentId: 1, beforeId: null });
    expect(planWikiDrop(TREE, 5, 3, 'inside')).toEqual({ parentId: 3, beforeId: null });
  });

  it('несуществующая цель не принимает узел', () => {
    expect(planWikiDrop(TREE, 5, 999, 'inside')).toBeNull();
  });

  it('нельзя в себя и в собственного потомка — ни внутрь, ни рядом с ним', () => {
    expect(planWikiDrop(TREE, 1, 1, 'inside')).toBeNull();
    expect(planWikiDrop(TREE, 1, 2, 'inside')).toBeNull();
    expect(planWikiDrop(TREE, 1, 4, 'before')).toBeNull();
    expect(planWikiDrop(TREE, 1, 2, 'after')).toBeNull();
  });

  it('последний ребёнок, брошенный на своего родителя, — ничего не меняет', () => {
    expect(planWikiDrop(TREE, 3, 1, 'inside')).toBeNull();
  });
});

describe('planWikiDrop: между соседями', () => {
  it('над строкой — встать перед ней, под её же родителем', () => {
    expect(planWikiDrop(TREE, 4, 3, 'before')).toEqual({ parentId: 1, beforeId: 3 });
  });

  it('над корневой строкой — подстатья поднимается на верхний уровень', () => {
    // Основной сценарий: поднять подстраницу, а не вложить её в соседа.
    expect(planWikiDrop(TREE, 4, 5, 'before')).toEqual({ parentId: null, beforeId: 5 });
  });

  it('под последней строкой уровня — в конец этого уровня', () => {
    expect(planWikiDrop(TREE, 4, 5, 'after')).toEqual({ parentId: null, beforeId: null });
  });

  it('под строкой в середине — перед её следующим соседом', () => {
    expect(planWikiDrop(TREE, 5, 2, 'after', false)).toEqual({ parentId: 1, beforeId: 3 });
  });

  it('под раскрытой строкой с детьми — первым в её ветке', () => {
    expect(planWikiDrop(TREE, 5, 2, 'after', true)).toEqual({ parentId: 2, beforeId: 4 });
  });

  it('на своё же место — ничего не делать', () => {
    // 2 и 3 — соседи под 1: «над 3» для 2 и «под 2» для 3 — это где они уже стоят.
    expect(planWikiDrop(TREE, 2, 3, 'before')).toBeNull();
    expect(planWikiDrop(TREE, 3, 2, 'after')).toBeNull();
  });

  it('сосед в той же ветке меняется местами', () => {
    expect(planWikiDrop(TREE, 3, 2, 'before')).toEqual({ parentId: 1, beforeId: 2 });
  });
});

describe('planWikiToRoot', () => {
  it('из вложенности — в конец верхнего уровня', () => {
    expect(planWikiToRoot(TREE, 4)).toEqual({ parentId: null, beforeId: null });
  });

  it('последний на верхнем уровне — уже там', () => {
    expect(planWikiToRoot(TREE, 5)).toBeNull();
  });
});

describe('planWikiLevelUp', () => {
  it('встаёт сразу после бывшего родителя, а не в конец уровня', () => {
    expect(planWikiLevelUp(TREE, 4)).toEqual({ parentId: 1, beforeId: 3 });
    expect(planWikiLevelUp(TREE, 3)).toEqual({ parentId: null, beforeId: 5 });
  });

  it('на верхнем уровне подниматься некуда', () => {
    expect(planWikiLevelUp(TREE, 5)).toBeNull();
    expect(planWikiLevelUp(TREE, 999)).toBeNull();
  });

  it('сирота с пропавшим родителем уже на верхнем уровне', () => {
    expect(planWikiLevelUp([...TREE, node({ id: 9, parentId: 777 })], 9)).toBeNull();
  });
});

describe('planWikiShift', () => {
  it('выше — встать перед предыдущим соседом', () => {
    expect(planWikiShift(TREE, 3, 'up')).toEqual({ parentId: 1, beforeId: 2 });
  });

  it('ниже — встать перед тем, кто через одного, или в конец', () => {
    expect(planWikiShift(TREE, 2, 'down')).toEqual({ parentId: 1, beforeId: null });
    expect(planWikiShift(TREE, 1, 'down')).toEqual({ parentId: null, beforeId: null });
  });

  it('первый не поднимается, последний не опускается, единственный — никуда', () => {
    expect(planWikiShift(TREE, 2, 'up')).toBeNull();
    expect(planWikiShift(TREE, 3, 'down')).toBeNull();
    expect(planWikiShift(TREE, 4, 'up')).toBeNull();
    expect(planWikiShift(TREE, 4, 'down')).toBeNull();
  });
});

describe('revealPath', () => {
  it('раскрывает свёрнутых предков узла, не трогая исходный набор', () => {
    const collapsed = new Set([1, 2, 5]);

    const next = revealPath(TREE, 4, collapsed);

    expect([...next]).toEqual([5]);
    expect([...collapsed].sort()).toEqual([1, 2, 5]);
  });
});

describe('resolveCreateParentId & formatWikiLocation (GitLab #324)', () => {
  it('для открытой папки возвращает саму папку, для статьи — её родительскую папку, для корня — null', () => {
    expect(resolveCreateParentId(TREE, null)).toBeNull();
    expect(resolveCreateParentId(TREE, 999)).toBeNull();
    // Открыта папка «Разработка» (2) — новая папка встаёт внутрь неё.
    expect(resolveCreateParentId(TREE, 2)).toBe(2);
    // Открыта статья «Стандарты кода» (4) внутри папки «Разработка» (2) — родитель 2.
    expect(resolveCreateParentId(TREE, 4)).toBe(2);
    // Открыта корневая статья «Доступы» (5) — родитель null (корень).
    expect(resolveCreateParentId(TREE, 5)).toBeNull();
  });

  it('строит полный путь раздела для диалога создания', () => {
    expect(formatWikiLocation(TREE, null, 'Вики')).toBe('в «Вики»');
    expect(formatWikiLocation(TREE, 1, 'Вики')).toBe('в «Вики / Платформа»');
    expect(formatWikiLocation(TREE, 2, 'Вики')).toBe('в «Вики / Платформа / Разработка»');
    expect(formatWikiLocation(TREE, 2, 'База знаний')).toBe('в «База знаний / Платформа / Разработка»');
    expect(formatWikiLocation(TREE, 777, 'Вики')).toBe('в «Вики»');
  });
});
