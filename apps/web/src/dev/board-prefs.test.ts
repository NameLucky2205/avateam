import { describe, it, expect } from 'vitest';
import {
  assignFolder,
  boardsInPersonalOrder,
  folderNames,
  legacyNamesToKeys,
  moveInOrder,
  projectKey,
  projectsByFolder,
  projectsInPersonalOrder,
  toggleKey,
} from './board-prefs';

/**
 * Папки проектов: список слева вырос до двух десятков строк, и человек попросил
 * группировку (жучок №52). Папка личная — как избранное и порядок.
 */
describe('папки проектов', () => {
  const groups = [
    { name: 'Онкопоиск', projectId: 1 },
    { name: 'Tyreman', projectId: 2 },
    { name: 'Без проекта', projectId: null },
  ];

  it('проекты вне папок идут последней группой, а не теряются', () => {
    const result = projectsByFolder(groups, { p1: 'Мои' });

    expect(result.map((f) => f.name)).toEqual(['Мои', '']);
    expect(result[0]!.projects.map((p) => p.name)).toEqual(['Онкопоиск']);
    expect(result[1]!.projects.map((p) => p.name)).toEqual(['Tyreman', 'Без проекта']);
  });

  it('папки идут по алфавиту', () => {
    expect(projectsByFolder(groups, { p1: 'Поддержка', p2: 'Мои' }).map((f) => f.name))
      .toEqual(['Мои', 'Поддержка', '']);
  });

  it('без папок вообще — одна безымянная группа со всеми проектами', () => {
    const result = projectsByFolder(groups, {});

    expect(result).toHaveLength(1);
    expect(result[0]!.name).toBe('');
    expect(result[0]!.projects).toHaveLength(3);
  });

  it('пустое имя вынимает проект из папки, не трогая соседей', () => {
    expect(assignFolder({ p1: 'Мои', p2: 'Мои' }, 'p1', '  ')).toEqual({ p2: 'Мои' });
  });

  it('имя папки обрезается по краям, исходный набор не меняется', () => {
    const folders = { p1: 'Мои' };
    const next = assignFolder(folders, 'p2', '  Поддержка  ');

    expect(next).toEqual({ p1: 'Мои', p2: 'Поддержка' });
    expect(folders).toEqual({ p1: 'Мои' });
  });

  it('имена папок — без повторов и по алфавиту', () => {
    expect(folderNames({ p1: 'Поддержка', p2: 'Мои', p3: 'Поддержка' })).toEqual(['Мои', 'Поддержка']);
  });
});

/**
 * Раскладка списка слева — личное дело каждого.
 *
 * 13.09.2026 владелец передвинул доску в проекте — и она передвинулась у всех:
 * порядок досок хранился в общей колонке boards.position. Избранное и порядок
 * проектов, наоборот, жили в localStorage одного браузера и привязывались к
 * ИМЕНИ проекта: переименовали проект — молча потеряли и то, и другое.
 *
 * Здесь — чистые функции этой раскладки; хранит их user_ui_prefs, то есть
 * сервер, по строке на человека.
 */

const group = (name: string, projectId: number | null) => ({ name, projectId });
const board = (id: number, position: number) => ({ id, position });

describe('ключ проекта', () => {
  /*
   * Ключ — id записи проекта, а не имя. Имя человек меняет когда захочет, и
   * привязка к нему теряла избранное на каждом переименовании.
   */
  it('у проекта с карточкой — его id', () => {
    expect(projectKey(group('КластерЗадач App', 60145))).toBe('p60145');
  });

  it('у группы без карточки — имя, другого опознавателя нет', () => {
    expect(projectKey(group('Без проекта', null))).toBe('n:Без проекта');
  });
});

describe('личный порядок проектов', () => {
  const groups = [group('Альфа', 1), group('Бета', 2), group('Гамма', 3)];

  it('выстраивает по сохранённому порядку', () => {
    const ordered = projectsInPersonalOrder(groups, ['p3', 'p1', 'p2']);

    expect(ordered.map((g) => g.name)).toEqual(['Гамма', 'Альфа', 'Бета']);
  });

  /*
   * Проект, заведённый после того, как человек разложил список, не должен
   * прыгать в середину: его место — в конце, там его и ищут.
   */
  it('новые проекты ставит в конец, не перемешивая разложенные', () => {
    const withNew = [...groups, group('Дельта', 4)];

    const ordered = projectsInPersonalOrder(withNew, ['p3', 'p1']);

    expect(ordered.map((g) => g.name)).toEqual(['Гамма', 'Альфа', 'Бета', 'Дельта']);
  });

  it('забывает ключи исчезнувших проектов, не ломая остальное', () => {
    const ordered = projectsInPersonalOrder(groups, ['p99', 'p2']);

    expect(ordered.map((g) => g.name)).toEqual(['Бета', 'Альфа', 'Гамма']);
  });

  it('без сохранённого порядка оставляет как есть', () => {
    expect(projectsInPersonalOrder(groups, []).map((g) => g.name)).toEqual(['Альфа', 'Бета', 'Гамма']);
  });
});

describe('личный порядок досок', () => {
  /*
   * Общий position остаётся умолчанием: пока человек ничего не двигал, он
   * видит порядок, заданный командой. Сдвинул — дальше командует его список.
   */
  it('пока человек не двигал, порядок общий', () => {
    const boards = [board(3, 2), board(1, 0), board(2, 1)];

    expect(boardsInPersonalOrder(boards, []).map((b) => b.id)).toEqual([1, 2, 3]);
  });

  it('сохранённый порядок перекрывает общий', () => {
    const boards = [board(1, 0), board(2, 1), board(3, 2)];

    expect(boardsInPersonalOrder(boards, [3, 1, 2]).map((b) => b.id)).toEqual([3, 1, 2]);
  });

  it('доску, заведённую позже, ставит в конец по общему порядку', () => {
    const boards = [board(1, 0), board(2, 1), board(3, 2), board(4, 3)];

    expect(boardsInPersonalOrder(boards, [3, 1]).map((b) => b.id)).toEqual([3, 1, 2, 4]);
  });
});

describe('перестановка перетаскиванием', () => {
  it('снизу вверх ставит перенесённое перед целью', () => {
    expect(moveInOrder([1, 2, 3, 4], 4, 2)).toEqual([1, 4, 2, 3]);
  });

  /*
   * Сверху вниз перенесённое занимает место цели, а не встаёт перед ней:
   * именно так список вёл себя до переезда настроек, и переучивать людей
   * ради внутренней симметрии незачем.
   */
  it('сверху вниз ставит перенесённое на место цели', () => {
    expect(moveInOrder([1, 2, 3, 4], 1, 3)).toEqual([2, 3, 1, 4]);
  });

  it('перенос на себя ничего не меняет', () => {
    expect(moveInOrder([1, 2, 3], 2, 2)).toEqual([1, 2, 3]);
  });

  /*
   * Порядок приходит из сохранённых настроек и живёт в реактивном состоянии:
   * правка на месте меняла бы его у всех, кто на него смотрит, минуя сохранение.
   */
  it('не трогает исходный список', () => {
    const before = [1, 2, 3];

    moveInOrder(before, 3, 1);

    expect(before).toEqual([1, 2, 3]);
  });

  it('дополняет порядок теми, кого в нём ещё нет', () => {
    expect(moveInOrder([], 2, 1, [1, 2, 3])).toEqual([2, 1, 3]);
  });
});

describe('избранное', () => {
  it('добавляет и убирает, возвращая новый список', () => {
    const added = toggleKey([], 'p1');
    const removed = toggleKey(added, 'p1');

    expect(added).toEqual(['p1']);
    expect(removed).toEqual([]);
  });

  it('не заводит дублей', () => {
    expect(toggleKey(['p1', 'p2'], 'p3')).toEqual(['p1', 'p2', 'p3']);
    expect(toggleKey(['p1', 'p2'], 'p2')).toEqual(['p1']);
  });
});

describe('переезд из браузера', () => {
  /*
   * В localStorage лежали имена. Пока проект на месте — имя опознаётся и
   * превращается в ключ; чего не нашли, то и не переносим: лучше потерять
   * строчку настройки, чем закрепить за живым проектом чужое избранное.
   */
  it('превращает сохранённые имена в ключи проектов', () => {
    const groups = [group('Альфа', 1), group('Без проекта', null)];

    expect(legacyNamesToKeys(['Альфа', 'Без проекта'], groups)).toEqual(['p1', 'n:Без проекта']);
  });

  it('имена, которых больше нет, отбрасывает', () => {
    expect(legacyNamesToKeys(['Альфа', 'Исчезнувший'], [group('Альфа', 1)])).toEqual(['p1']);
  });
});
