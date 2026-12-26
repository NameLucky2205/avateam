import { describe, expect, it } from 'vitest';
import { devScreenHash, parseLinkId, parseDevScreen, pickStartBoard } from './board-start';

const open = (id: number) => ({ id, closedAt: null });
const closed = (id: number) => ({ id, closedAt: '2026-10-21T03:00:00.000Z' });

describe('доска при входе в «Разработку»', () => {
  it('ссылка на недоступную доску не подменяется другой (GitLab #135)', () => {
    // member видит только доски без проекта — 1, 160, 161; доска 18 в скрытом проекте.
    const choice = pickStartBoard({ boards: [open(1), open(160), open(161)], linkId: 18, lastId: 160 });
    expect(choice).toEqual({ kind: 'missing', id: 18 });
  });

  it('ссылка на закрытую доску её и открывает', () => {
    expect(pickStartBoard({ boards: [open(1), closed(18)], linkId: 18, lastId: 1 }))
      .toEqual({ kind: 'board', id: 18 });
  });

  it('без ссылки последняя закрытая не открывается — берётся открытая (GitLab #137)', () => {
    expect(pickStartBoard({ boards: [closed(18), open(104), open(105)], linkId: null, lastId: 18 }))
      .toEqual({ kind: 'board', id: 104 });
  });

  it('без ссылки последняя открытая — главнее избранного', () => {
    expect(pickStartBoard({ boards: [open(1), open(2), open(3)], linkId: null, lastId: 3, favoriteIds: [2] }))
      .toEqual({ kind: 'board', id: 3 });
  });

  it('избранный проект — если последней открытой нет', () => {
    expect(pickStartBoard({ boards: [open(1), open(2), closed(3)], linkId: null, lastId: 99, favoriteIds: [3, 2] }))
      .toEqual({ kind: 'board', id: 2 });
  });

  it('первая открытая, даже если закрытая стоит в списке раньше (GitLab #137)', () => {
    expect(pickStartBoard({ boards: [closed(1), open(2)], linkId: null, lastId: null }))
      .toEqual({ kind: 'board', id: 2 });
  });

  it('открытых досок нет — закрытую без ссылки не открываем', () => {
    expect(pickStartBoard({ boards: [closed(1), closed(2)], linkId: null, lastId: 1 })).toEqual({ kind: 'none' });
    expect(pickStartBoard({ boards: [], linkId: null, lastId: null })).toEqual({ kind: 'none' });
  });
});

describe('номер из адреса', () => {
  it('только целое положительное число', () => {
    expect(parseLinkId('161')).toBe(161);
    expect(parseLinkId(null)).toBeNull();
    expect(parseLinkId('')).toBeNull();
    expect(parseLinkId('0')).toBeNull();
    expect(parseLinkId('12abc')).toBeNull();
    expect(parseLinkId('-5')).toBeNull();
    expect(parseLinkId('99999999999999999999')).toBeNull();
  });
});

describe('вкладка «Разработки» в адресе (GitLab #145)', () => {
  it('известная вкладка читается из адреса', () => {
    expect(parseDevScreen('reports')).toBe('reports');
    expect(parseDevScreen('projects')).toBe('projects');
    expect(parseDevScreen('roadmap')).toBe('roadmap');
    expect(parseDevScreen('mine')).toBe('mine');
    expect(parseDevScreen('intake')).toBe('intake');
    expect(parseDevScreen('backlog')).toBe('backlog');
  });

  it('без вкладки и с мусором — «Доска»', () => {
    expect(parseDevScreen(null)).toBe('board');
    expect(parseDevScreen('admin')).toBe('board');
  });

  it('статья вики без вкладки открывает «Вики» — так выглядят старые ссылки на статьи', () => {
    expect(parseDevScreen(null, true)).toBe('wiki');
    expect(parseDevScreen('мусор', true)).toBe('wiki');
  });

  it('явная вкладка главнее статьи в адресе', () => {
    expect(parseDevScreen('reports', true)).toBe('reports');
    expect(parseDevScreen('board', true)).toBe('board');
  });

  it('«Доска» в адрес не пишется, остальные вкладки — пишутся', () => {
    expect(devScreenHash('board')).toBeNull();
    expect(devScreenHash('reports')).toBe('reports');
    expect(devScreenHash('wiki')).toBe('wiki');
  });
});
