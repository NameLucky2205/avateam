import { describe, expect, it } from 'vitest';
import type { BoardStatusTransitions } from '../api/boards';
import { allowedColumnsForCard, evaluateColumnDrop, FORBIDDEN_TRANSITION_HINT } from './board-transitions';

const graph: BoardStatusTransitions = {
  hasGraph: true,
  byFromStatusId: {
    1: [{ toStatusId: 2, toStatusKey: 'in_progress', requireComment: false }],
    2: [
      { toStatusId: 3, toStatusKey: 'review', requireComment: true },
      { toStatusId: 5, toStatusKey: 'cancelled', requireComment: true },
    ],
  },
  byFromStatusKey: {
    new: [{ toStatusId: 2, toStatusKey: 'in_progress', requireComment: false }],
    in_progress: [
      { toStatusId: 3, toStatusKey: 'review', requireComment: true },
      { toStatusId: 5, toStatusKey: 'cancelled', requireComment: true },
    ],
  },
  wildcard: [{ toStatusId: 5, toStatusKey: 'cancelled', requireComment: true }],
};

describe('evaluateColumnDrop (GitLab #153)', () => {
  it('без графа переходов разрешает любую колонку без комментария', () => {
    const card = { columnId: 10, statusKey: 'new', typeKey: 'task', isPrimary: true };
    const col = { id: 40, statusKey: 'done' };
    expect(evaluateColumnDrop(card, col, null)).toEqual({ allowed: true, requireComment: false });
    expect(evaluateColumnDrop(card, col, { hasGraph: false, byFromStatusId: {}, byFromStatusKey: {}, wildcard: [] }))
      .toEqual({ allowed: true, requireComment: false });
  });

  it('разрешает допустимый переход и сообщает requireComment', () => {
    const cardNew = { columnId: 10, statusKey: 'new', typeKey: 'task', isPrimary: true };
    expect(evaluateColumnDrop(cardNew, { id: 20, statusKey: 'in_progress' }, graph))
      .toEqual({ allowed: true, requireComment: false });

    const cardWorking = { columnId: 20, statusKey: 'in_progress', typeKey: 'task', isPrimary: true };
    expect(evaluateColumnDrop(cardWorking, { id: 30, statusKey: 'review' }, graph))
      .toEqual({ allowed: true, requireComment: true });
  });

  it('запрещает переход в недопустимую колонку с подсказкой «Переход запрещён»', () => {
    const cardNew = { columnId: 10, statusKey: 'new', typeKey: 'task', isPrimary: true };
    expect(evaluateColumnDrop(cardNew, { id: 40, statusKey: 'done' }, graph))
      .toEqual({ allowed: false, requireComment: false, reason: FORBIDDEN_TRANSITION_HINT });
  });

  it('всегда разрешает свою колонку, колонку с тем же статусом и визуальную колонку без statusKey', () => {
    const card = { columnId: 10, statusKey: 'new', typeKey: 'task', isPrimary: true };
    expect(evaluateColumnDrop(card, { id: 10, statusKey: 'new' }, graph))
      .toEqual({ allowed: true, requireComment: false });
    expect(evaluateColumnDrop(card, { id: 15, statusKey: 'new' }, graph))
      .toEqual({ allowed: true, requireComment: false });
    expect(evaluateColumnDrop(card, { id: 99, statusKey: null }, graph))
      .toEqual({ allowed: true, requireComment: false });
  });

  it('второстепенное размещение (isPrimary: false) статус не меняет — разрешено везде', () => {
    const card = { columnId: 10, statusKey: 'new', typeKey: 'task', isPrimary: false };
    expect(evaluateColumnDrop(card, { id: 40, statusKey: 'done' }, graph))
      .toEqual({ allowed: true, requireComment: false });
  });

  it('карточка без статуса использует wildcard-переходы', () => {
    const card = { columnId: 10, statusKey: null, typeKey: 'task', isPrimary: true };
    expect(evaluateColumnDrop(card, { id: 50, statusKey: 'cancelled' }, graph))
      .toEqual({ allowed: true, requireComment: true });
    expect(evaluateColumnDrop(card, { id: 40, statusKey: 'done' }, graph))
      .toEqual({ allowed: false, requireComment: false, reason: FORBIDDEN_TRANSITION_HINT });
  });

  it('allowedColumnsForCard рассчитывает статус для всех колонок доски разом', () => {
    const card = { columnId: 20, statusKey: 'in_progress', typeKey: 'task', isPrimary: true };
    const cols = [
      { id: 10, statusKey: 'new' },
      { id: 20, statusKey: 'in_progress' },
      { id: 30, statusKey: 'review' },
      { id: 40, statusKey: 'done' },
      { id: 50, statusKey: null },
    ];
    const map = allowedColumnsForCard(card, cols, graph);
    expect(map.get(10)?.allowed).toBe(false);
    expect(map.get(20)).toEqual({ allowed: true, requireComment: false });
    expect(map.get(30)).toEqual({ allowed: true, requireComment: true });
    expect(map.get(40)?.allowed).toBe(false);
    expect(map.get(50)).toEqual({ allowed: true, requireComment: false });
  });
});
