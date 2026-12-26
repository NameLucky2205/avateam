import { describe, expect, it } from 'vitest';
import {
  activeTopItem, boardOfProject, boardsToAskSprints, navLevel, projectForLink, projectHash, projectNav,
  screenAfterSwitch, screenWithProject, teamHasSprints, topNav,
} from './dev-nav';

const b = (id: number, kind = 'standard', closedAt: string | null = null) => ({ id, kind, closedAt });
const labels = (items: readonly { label: string }[]): string[] => items.map((i) => i.label);

describe('состав полос (GitLab #387, #429)', () => {
  it('над проектами — шесть пунктов, включая «Проверку»', () => {
    expect(labels(topNav())).toEqual(['Моя работа', 'Проекты', 'Релизы', 'Проверка', 'Люди и загрузка', 'Отчёты']);
  });

  it('внутри проекта — только пункты с работающим экраном', () => {
    const items = labels(projectNav({ projectId: 7, hasSprints: true, looseBoards: false }));
    expect(items).toEqual(['Обзор', 'Замыслы', 'Разбор', 'Бэклог', 'Спринт', 'Проверка', 'Релизы', 'Код и выкладка', 'Вики', 'Отчёты', 'Настройки']);
    for (const missing of ['Доска', 'База знаний']) expect(items).not.toContain(missing);
  });

  it('у команды без спринтов тот же пункт называется «Поток»', () => {
    expect(labels(projectNav({ projectId: 7, hasSprints: false, looseBoards: false }))).toContain('Поток');
  });

  it('без проекта — разбор, проверка и вики, а доски — только если есть доски без проекта', () => {
    expect(labels(projectNav({ projectId: null, hasSprints: false, looseBoards: false }))).toEqual(['Разбор', 'Проверка', 'Вики']);
    expect(labels(projectNav({ projectId: null, hasSprints: false, looseBoards: true }))).toEqual(['Разбор', 'Проверка', 'Поток', 'Вики']);
  });
});

describe('уровень экрана', () => {
  it('«Релизы», «Проверка» и «Отчёты» без проекта — общие, с проектом — его', () => {
    for (const screen of ['roadmap', 'qa', 'reports'] as const) {
      expect(navLevel(screen, null)).toBe('top');
      expect(navLevel(screen, 7)).toBe('project');
    }
  });

  it('внутри проекта наверху подсвечены «Проекты»', () => {
    expect(activeTopItem('board', 7)).toBe('projects');
    expect(activeTopItem('reports', 7)).toBe('projects');
    expect(activeTopItem('reports', null)).toBe('reports');
  });
});

describe('смена проекта', () => {
  it('человек остаётся на том же экране', () => {
    for (const s of ['overview', 'ideas', 'intake', 'backlog', 'board', 'qa', 'roadmap', 'code', 'wiki', 'reports', 'settings'] as const) {
      expect(screenAfterSwitch(s, 7, 8)).toBe(s);
    }
  });

  it('«Все проекты» — экраны с общим видом (вики, разбор, проверка, релизы, отчёты) остаются, проектные ведут в разбор', () => {
    expect(screenAfterSwitch('wiki', 7, null)).toBe('wiki');
    expect(screenAfterSwitch('intake', 7, null)).toBe('intake');
    expect(screenAfterSwitch('qa', 7, null)).toBe('qa');
    expect(screenAfterSwitch('reports', 7, null)).toBe('reports');
    expect(screenAfterSwitch('roadmap', 7, null)).toBe('roadmap');
    expect(screenAfterSwitch('code', 7, null)).toBe('intake');
    expect(screenAfterSwitch('overview', 7, null)).toBe('intake');
    expect(screenAfterSwitch('settings', 7, null)).toBe('intake');
  });

  it('обзор, замыслы, бэклог, код и настройки без проекта открывают список проектов', () => {
    expect(screenWithProject('overview', null)).toBe('projects');
    expect(screenWithProject('ideas', null)).toBe('projects');
    expect(screenWithProject('settings', null)).toBe('projects');
    expect(screenWithProject('backlog', null)).toBe('projects');
    expect(screenAfterSwitch('backlog', 7, null)).toBe('intake');
    expect(screenAfterSwitch('ideas', 7, null)).toBe('intake');
    expect(screenWithProject('code', 7)).toBe('code');
  });
});

describe('ссылка без проекта', () => {
  it('экран одного проекта открывается в последнем, общие и старые ссылки — как были', () => {
    expect(projectForLink('overview', null, 8)).toBe(8);
    expect(projectForLink('code', null, 8)).toBe(8);
    expect(projectForLink('backlog', null, 8)).toBe(8);
    expect(projectForLink('settings', null, 8)).toBe(8);
    expect(projectForLink('code', 7, 8)).toBe(7);
    expect(projectForLink('code', null, null)).toBeNull();
    for (const s of ['intake', 'wiki', 'roadmap', 'reports', 'projects', 'board'] as const) expect(projectForLink(s, null, 8)).toBeNull();
  });
});

describe('проект в адресе', () => {
  it('не пишется у общих экранов и у доски, которая сама знает свой проект', () => {
    expect(projectHash('projects', 7, true)).toBeNull();
    expect(projectHash('board', 7, true)).toBeNull();
    expect(projectHash('board', 7, false)).toBe('7');
    expect(projectHash('intake', 7, true)).toBe('7');
  });
});

describe('«Спринт» или «Поток»', () => {
  it('открытая доска-спринт решает без вопроса к серверу', () => {
    const boards = [b(1), b(2, 'sprint')];
    expect(teamHasSprints(boards, new Map())).toBe(true);
    expect(boardsToAskSprints(boards, new Map())).toEqual([]);
  });

  it('про постоянные доски спрашиваем один раз; закрытые и вехи не в счёт', () => {
    const boards = [b(1), b(2, 'backlog'), b(3, 'milestones'), b(4, 'standard', '2026-10-21')];
    expect(boardsToAskSprints(boards, new Map())).toEqual([1, 2]);
    expect(boardsToAskSprints(boards, new Map([[1, false]]))).toEqual([2]);
    expect(teamHasSprints(boards, new Map([[1, false], [2, false]]))).toBe(false);
    expect(teamHasSprints(boards, new Map([[2, true]]))).toBe(true);
  });

  it('закрытая доска-спринт команду спринтовой не делает', () => {
    expect(teamHasSprints([b(1), b(2, 'sprint', '2026-10-21')], new Map())).toBe(false);
  });
});

describe('доска проекта при входе', () => {
  it('последняя открытая, иначе первая рабочая, вехи — когда другой нет', () => {
    expect(boardOfProject([b(1), b(2)], 2)).toBe(2);
    expect(boardOfProject([b(3, 'milestones'), b(1)], 99)).toBe(1);
    expect(boardOfProject([b(3, 'milestones')], null)).toBe(3);
    expect(boardOfProject([b(1, 'standard', '2026-10-21')], 1)).toBeNull();
  });
});

describe('числа на вкладках (GitLab #402)', () => {
  const nav = (counts: Parameters<typeof projectNav>[0]['counts'], projectId: number | null = 7) =>
    new Map(projectNav({ projectId, hasSprints: true, looseBoards: true, counts }).map((i) => [i.key, i]));
  it('пока числа не пришли — вкладки как прежде', () => {
    expect([...nav(null).values()].every((i) => i.count === undefined)).toBe(true);
    expect(nav(null).get('board')?.label).toBe('Спринт');
  });
  it('разбор, бэклог, релизы и имя спринта; ноль разбора виден, ноль релизов — нет', () => {
    const items = nav({ intake: 0, backlog: 90, releases: 0, sprint: 'Спринт 24' });
    expect(items.get('intake')?.count).toBe(0);
    expect(items.get('backlog')?.count).toBe(90);
    expect(items.get('roadmap')?.count).toBeUndefined();
    expect(items.get('board')?.label).toBe('Спринт 24');
    expect(nav({ intake: 1, backlog: 1, releases: 3, sprint: null }).get('roadmap')?.count).toBe(3);
  });
  it('длинное имя спринта — только в подсказке; без проекта чисел нет', () => {
    const counts = { intake: 5, backlog: 1, releases: 1, sprint: 'Запуск пилота у заказчика' };
    expect(nav(counts).get('board')).toMatchObject({ label: 'Спринт', hint: 'Доски проекта. Идёт «Запуск пилота у заказчика»' });
    expect(nav(counts, null).get('intake')?.count).toBeUndefined();
    expect(nav(counts, null).get('board')?.label).toBe('Спринт');
  });
});
