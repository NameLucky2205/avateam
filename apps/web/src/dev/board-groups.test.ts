import { describe, it, expect } from 'vitest';
import {
  ARCHIVE_GROUP, groupAfterArchive, groupBoardsByProject, mayCreateBoardIn, mayManageBoards, NO_PROJECT,
  openBoardsOf, resolveActiveGroup, projectsAsTree, projectsUnderProducts } from './board-groups';
import type { Board } from '../api';

const board = (over: Partial<Board>): Board => ({
  id: 1, projectId: null, projectName: null, name: 'Доска', kind: 'standard',
  startsOn: null, endsOn: null, goal: null, position: 0, closedAt: null,
  moveOnStatus: true, cardCount: 0, columns: [], ...over,
});

describe('groupBoardsByProject', () => {
  it('не путает суффикс одноимённого проекта с настоящим названием другого', () => {
    const groups = groupBoardsByProject([
      board({ projectId: 10, projectName: 'Личный' }),
      board({ projectId: 20, projectName: 'Личный' }),
      board({ projectId: 30, projectName: 'Личный · #10' }),
      board({ projectId: 40, projectName: 'Личный · #10 (2)' }),
    ]);
    expect(new Set(groups.map(group => group.name)).size).toBe(groups.length);
    expect(groups.find(group => group.name === 'Личный · #10')?.projectId).toBe(30);
    expect(groups[0]?.name).toBe('Личный · #10 (3)');
    expect(groups[0]?.title).toBe('Личный');
  });
  it('не смешивает одноимённые личные проекты разных создателей', () => {
    const groups = groupBoardsByProject([
      board({ id: 1, projectId: 10, projectName: 'Личный', projectCanManageVisibility: false }),
      board({ id: 2, projectId: 20, projectName: 'Личный', projectCanManageVisibility: true }),
      board({ id: 3, projectId: 20, projectName: 'Личный' }),
    ]);
    expect(groups.map(g => [g.name, g.title, g.projectId])).toEqual([
      ['Личный · #10', 'Личный', 10], ['Личный · #20', 'Личный', 20],
    ]);
    expect(groups[1]?.boards.map(b => b.id)).toEqual([2, 3]);
    expect(groups[0]?.boards.some(b => b.projectCanManageVisibility)).toBe(false);
    expect(groups[1]?.boards.some(b => b.projectCanManageVisibility)).toBe(true);
  });
  it('собирает доски одного проекта в одну группу', () => {
    // Arrange
    const boards = [
      board({ id: 1, projectId: 60179, projectName: 'АТЛАС', name: 'Доработки' }),
      board({ id: 2, projectId: 60179, projectName: 'АТЛАС', name: 'Релизы' }),
    ];

    // Act
    const groups = groupBoardsByProject(boards);

    // Assert
    expect(groups).toHaveLength(1);
    expect(groups[0]?.name).toBe('АТЛАС');
    expect(groups[0]?.projectId).toBe(60179);
    expect(groups[0]?.boards.map((b) => b.short)).toEqual(['Доработки', 'Релизы']);
  });

  it('доску без проекта кладёт в отдельную группу, а не теряет', () => {
    const groups = groupBoardsByProject([board({ id: 3, name: 'Тест доска' })]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.name).toBe(NO_PROJECT);
    expect(groups[0]?.projectId).toBeNull();
  });

  it('разделитель « · » в имени доски больше не делит на проекты', () => {
    // Прежняя схема сделала бы отсюда проект «ПОРТАЛ»; теперь имя доски — просто имя.
    const groups = groupBoardsByProject([
      board({ id: 4, projectId: 77, projectName: 'portal', name: 'ПОРТАЛ · Баги' }),
    ]);

    expect(groups.map((g) => g.name)).toEqual(['portal']);
    expect(groups[0]?.boards[0]?.short).toBe('ПОРТАЛ · Баги');
  });

  it('пустое имя проекта считает отсутствующим', () => {
    const groups = groupBoardsByProject([
      board({ id: 5, projectId: 88, projectName: '   ', name: 'Доска' }),
    ]);

    expect(groups[0]?.name).toBe(NO_PROJECT);
  });

  it('переносит логотип проекта в группу для списка и переключателя (#372)', () => {
    const groups = groupBoardsByProject([
      board({ id: 1, projectId: 7, projectName: 'Team ERP', projectLogoUrl: '/api/projects/7/logo?v=abc' }),
      board({ id: 2, projectId: 8, projectName: 'Без лого' }),
    ]);

    expect(groups[0]?.logoUrl).toBe('/api/projects/7/logo?v=abc');
    expect(groups[1]?.logoUrl).toBeNull();
  });
});

describe('право управления досками (GitLab #133)', () => {
  it('кнопки управления — только если сервер разрешил каждую доску', () => {
    expect(mayManageBoards([board({ canManage: true }), board({ canManage: true })])).toBe(true);
    expect(mayManageBoards([board({ canManage: true }), board({ canManage: false })])).toBe(false);
  });

  it('старый ответ сервера без canManage кнопку не прячет — решает сервер', () => {
    expect(mayManageBoards([board({})])).toBe(true);
  });

  it('доску без проекта заводит только администратор', () => {
    const none = { projectId: null, boards: [] };
    expect(mayCreateBoardIn(none, false)).toBe(false);
    expect(mayCreateBoardIn(none, true)).toBe(true);
    expect(mayCreateBoardIn(null, false)).toBe(false);
  });

  it('в проекте — его создатель, остальным кнопки нет', () => {
    const own = { projectId: 7, boards: [{ ...board({ projectId: 7, projectCanManageVisibility: true }), short: 'Д' }] };
    const alien = { projectId: 8, boards: [{ ...board({ projectId: 8, projectCanManageVisibility: false }), short: 'Д' }] };
    expect(mayCreateBoardIn(own, false)).toBe(true);
    expect(mayCreateBoardIn(alien, false)).toBe(false);
  });
});

describe('закрытые доски — только в «Архиве» (GitLab #138)', () => {
  const groups = [
    { name: 'Платформа', boards: [{ id: 104, closedAt: null }, { id: 18, closedAt: '2026-10-21T03:00:00Z' }] },
    { name: 'Без проекта', boards: [{ id: 1, closedAt: null }] },
    { name: 'Старый', boards: [{ id: 7, closedAt: '2026-09-13T03:00:00Z' }] },
  ];
  const visibleNames = ['Платформа', 'Без проекта'];

  it('в списке проекта остаются только открытые доски', () => {
    expect(openBoardsOf(groups[0]!.boards).map((b) => b.id)).toEqual([104]);
  });

  it('открытая закрытая доска подсвечивает «Архив», а не проект', () => {
    expect(resolveActiveGroup({ picked: null, visibleNames, groups, activeBoardId: 18 })).toBe(ARCHIVE_GROUP);
  });

  it('открытая рабочая доска подсвечивает свой проект', () => {
    expect(resolveActiveGroup({ picked: null, visibleNames, groups, activeBoardId: 104 })).toBe('Платформа');
  });

  it('выбранный щелчком проект главнее доски, пока он в списке', () => {
    expect(resolveActiveGroup({ picked: 'Без проекта', visibleNames, groups, activeBoardId: 18 })).toBe('Без проекта');
    expect(resolveActiveGroup({ picked: 'Пропавший', visibleNames, groups, activeBoardId: 104 })).toBe('Платформа');
  });

  it('без открытой доски — первый проект списка', () => {
    expect(resolveActiveGroup({ picked: null, visibleNames, groups, activeBoardId: null })).toBe('Платформа');
  });

  it('«Назад» из архива ведёт в проект закрытой доски, если он в списке', () => {
    expect(groupAfterArchive({ visibleNames, groups, activeBoardId: 18 })).toBe('Платформа');
  });

  it('проект доски ушёл из списка целиком — «Назад» ведёт в первый проект', () => {
    expect(groupAfterArchive({ visibleNames, groups, activeBoardId: 7 })).toBe('Платформа');
    expect(groupAfterArchive({ visibleNames: [], groups, activeBoardId: 7 })).toBeNull();
  });
});

describe('дерево проектов в списке слева (GitLab #372)', () => {
  const g = (projectId: number | null, parentId: number | null = null) => ({ projectId, parentId, name: `p${projectId}` });
  const shape = (list: ReturnType<typeof g>[]) => projectsAsTree(list).map((t) => `${t.group.name}:${t.depth}`);

  it('вложенный идёт сразу за родителем, порядок верхнего уровня и соседей сохраняется', () => {
    expect(shape([g(3), g(11, 1), g(1), g(2), g(12, 1), g(21, 11)]))
      .toEqual(['p3:0', 'p1:0', 'p11:1', 'p21:2', 'p12:1', 'p2:0']);
  });

  it('родителя нет в списке — проект остаётся на верхнем уровне, а не пропадает', () => {
    expect(shape([g(5, 99), g(6)])).toEqual(['p5:0', 'p6:0']);
  });

  it('доски без проекта, проект «сам в себе» и круг в данных ничего не ломают и не теряют', () => {
    expect(shape([g(null), g(7, 7), g(8, 9), g(9, 8)]).sort()).toEqual(['p7:0', 'p8:0', 'p9:1', 'pnull:0'].sort());
    expect(projectsAsTree([])).toEqual([]);
  });

  it('группа берёт родителя проекта из доски', () => {
    const base = { name: 'Доска', kind: 'standard', cardCount: 0, columns: [], position: 0, moveOnStatus: false, goal: null, startsOn: null, endsOn: null, closedAt: null };
    const groups = groupBoardsByProject([
      { ...base, id: 1, projectId: 10, projectName: 'Продукт' },
      { ...base, id: 2, projectId: 11, projectName: 'Пилот', projectParentId: '10' },
    ] as never);
    expect(groups.map((x) => [x.projectId, x.parentId])).toEqual([[10, null], [11, 10]]);
  });
});

describe('projectsUnderProducts (GitLab #386)', () => {
  const g = (projectId: number, parentId: number | null = null, product: { id: number; title: string } | null = null) => ({ projectId, parentId, product });
  const portal = { id: 1, title: 'Портал' };
  it('продукта строкой нет — его проекты собраны под подписью на месте первого', () => {
    expect(projectsUnderProducts([g(5), g(2, 1, portal), g(6), g(3, 1, portal), g(4, 3, portal)]).map((r) => [r.group.projectId, r.depth, r.heading])).toEqual([
      [5, 0, null], [2, 1, 'Портал'], [3, 1, null], [4, 2, null], [6, 0, null],
    ]);
  });
  it('продукт есть строкой — он и есть заголовок, подписи нет', () => {
    expect(projectsUnderProducts([g(1), g(2, 1, portal)]).map((r) => [r.group.projectId, r.depth, r.heading])).toEqual([[1, 0, null], [2, 1, null]]);
  });
  it('без продуктов список тот же, что раньше', () => {
    const list = [g(3), g(1), g(2, 1), g(9, 77)];
    expect(projectsUnderProducts(list).map(({ group, depth }) => ({ group, depth }))).toEqual(projectsAsTree(list).map(({ group, depth }) => ({ group, depth })));
    expect(projectsUnderProducts(list).every((r) => r.heading === null)).toBe(true);
  });
});
