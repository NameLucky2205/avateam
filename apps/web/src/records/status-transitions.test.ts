import { describe, expect, it } from 'vitest';
import { checkStatusTransition, forbiddenTransitionMessage, type StatusTransitionRule } from './status-transitions';

describe('checkStatusTransition (#244)', () => {
  it('разрешает любые переходы, если граф пуст, и всегда разрешает тот же статус', () => {
    expect(checkStatusTransition([], 'draft', 'finished')).toEqual({ allowed: true, requireComment: false });
    const graph: StatusTransitionRule[] = [
      { fromStatusKey: 'draft', toStatusKey: 'active', requireComment: false, allowedRoles: null, allowed: true },
    ];
    expect(checkStatusTransition(graph, 'draft', 'draft')).toEqual({ allowed: true, requireComment: false });
  });

  it('применяет приоритет конкретного перехода над wildcard и учитывает гвард роли', () => {
    const graph: StatusTransitionRule[] = [
      { fromStatusKey: null, toStatusKey: 'cancelled', requireComment: false, allowedRoles: null, allowed: true },
      { fromStatusKey: 'done', toStatusKey: 'cancelled', requireComment: true, allowedRoles: ['owner'], allowed: false },
      { fromStatusKey: 'new', toStatusKey: 'in_progress', requireComment: true, allowedRoles: null, allowed: true },
    ];

    expect(checkStatusTransition(graph, 'new', 'in_progress')).toEqual({ allowed: true, requireComment: true });
    expect(checkStatusTransition(graph, 'new', 'cancelled')).toEqual({ allowed: true, requireComment: false });
    expect(checkStatusTransition(graph, 'done', 'cancelled')).toEqual({
      allowed: false,
      requireComment: false,
      reason: 'role',
    });
    expect(checkStatusTransition(graph, 'done', 'new')).toEqual({
      allowed: false,
      requireComment: false,
      reason: 'process',
    });
  });

  it('формирует понятное русское сообщение для запрета процесса и роли', () => {
    expect(forbiddenTransitionMessage('Черновик', 'Завершён', 'process'))
      .toBe('Переход из «Черновик» в «Завершён» запрещён правилами процесса');
    expect(forbiddenTransitionMessage('Черновик', 'Завершён', 'role'))
      .toBe('Переход из «Черновик» в «Завершён» недоступен вашей роли');
  });
});
