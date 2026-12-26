import { describe, expect, it } from 'vitest';
import { inScope, productStrip, restoreProductScope, scopeProjectIds, scopeProjectsOf, type ScopeProject } from './product-scope';

const p = (
  id: number,
  name: string,
  parentId: number | null = null,
  kind: ScopeProject['kind'] = null,
  isProduct = false,
): ScopeProject => ({ id, name, parentId, kind, isProduct });

const projects = [
  p(1, 'Платформа', null, 'internal', true), p(2, 'Релиз 3.6', 1), p(3, 'Пилот', 2, 'external'),
  p(4, 'КластерЗадач', null, 'internal'), p(5, 'Аудит стенда', 4),
  p(6, 'Вендор', null, 'external'), p(7, 'Личное'), p(8, 'Скрытый родитель', 99),
  p(9, 'Внутренний без продукта', null, 'internal'),
];

describe('продукт — переключатель раздела (GitLab #423)', () => {
  it('продукт — только проект с отметкой «Сам продукт», остальные внутренние — в «Без продукта»', () => {
    const strip = productStrip(projects);
    expect(strip.products).toEqual([{ id: 1, name: 'Платформа', projects: 3 }]);
    expect(strip.external).toBe(1);
    // Верхние внутренние без отметки «Сам продукт» (даже с вложенными), проекты без типа и со скрытым родителем.
    expect(strip.unsorted).toBe(4);
  });
  it('область продукта — он сам и всё вложенное; «Без продукта» забирает остальные верхние с их вложенными', () => {
    expect([...scopeProjectIds(projects, 1)!].sort((a, b) => a - b)).toEqual([1, 2, 3]);
    expect(scopeProjectIds(projects, 'all')).toBeNull();
    expect([...scopeProjectIds(projects, 'external')!]).toEqual([6]);
    expect([...scopeProjectIds(projects, 'unsorted')!].sort((a, b) => a - b)).toEqual([4, 5, 7, 8, 9]);
  });
  it('ни один проект не теряется: области вместе покрывают все проекты', () => {
    const strip = productStrip(projects);
    const covered = new Set<number>();
    for (const s of [...strip.products.map((x) => x.id), 'external' as const, 'unsorted' as const]) {
      for (const id of scopeProjectIds(projects, s)!) covered.add(id);
    }
    expect(covered.size).toBe(projects.length);
  });
  it('цикл во вложенности не зацикливает', () => {
    const loop = [p(1, 'А', 2), p(2, 'Б', 1)];
    expect(productStrip(loop).products).toEqual([]);
    expect(scopeProjectIds(loop, 1)!.size).toBe(2);
  });
  it('сохранённый выбор продукта, внешних и «Без продукта» не теряется; не-продукт сбрасывается на «все»', () => {
    expect(restoreProductScope('1', projects)).toBe(1);
    expect(restoreProductScope('4', projects)).toBe('all');
    expect(restoreProductScope('9', projects)).toBe('all');
    expect(restoreProductScope('777', projects)).toBe('all');
    expect(restoreProductScope('7', projects)).toBe('all');
    expect(restoreProductScope('external', projects)).toBe('external');
    expect(restoreProductScope('unsorted', projects)).toBe('unsorted');
    expect(restoreProductScope(null, projects)).toBe('all');
  });
  it('в области остаются только записи её проектов; без проекта — только во «всех»', () => {
    const boards = [{ projectId: 2 }, { projectId: 6 }, { projectId: null }];
    expect(inScope(boards, scopeProjectIds(projects, 1), (b) => b.projectId)).toEqual([{ projectId: 2 }]);
    expect(inScope(boards, null, (b) => b.projectId)).toHaveLength(3);
  });
});

describe('scopeProjectsOf (GitLab #386)', () => {
  const portal = { id: 1, title: 'Портал' };
  it('продукт без досок остаётся продуктом в отборе', () => {
    const list = scopeProjectsOf([{ projectId: 2, title: 'Приложение', parentId: 1, product: portal }, { projectId: 7, title: 'Личное' }, { projectId: null, title: 'Без проекта' }]);
    expect(productStrip(list).products).toEqual([{ id: 1, name: 'Портал', projects: 2 }]);
    expect([...scopeProjectIds(list, 1)!].sort()).toEqual([1, 2]);
  });
  it('без продуктов список тот же', () => {
    expect(scopeProjectsOf([{ projectId: 2, title: 'А', parentId: 99, kind: 'external' }])).toEqual([{ id: 2, name: 'А', parentId: 99, kind: 'external', isProduct: false }]);
  });
});
