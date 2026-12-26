import { describe, expect, it, vi } from 'vitest';
import { RETURN_REASON_REQUIRED_CODE, TASK_RETURN_REASON_KEYS } from '@avateam/shared';
import type { Db } from '../db.js';
import {
  enforceReturnReason,
  isTaskReturnTransition,
  parseStoredReturnReason,
  validateReturnReason,
} from './return-reason.js';

function fakeDb(assigneeIds: number[]): Db {
  return {
    query: vi.fn().mockResolvedValue({
      rows: assigneeIds.map((userId) => ({ userId })),
      rowCount: assigneeIds.length,
    }),
  } as unknown as Db;
}

describe('isTaskReturnTransition (#404)', () => {
  it('считает возвратом переход задачи с проверки на более ранний активный статус', () => {
    expect(isTaskReturnTransition(
      'task',
      { key: 'review', active: true, position: 3 },
      { key: 'in_progress', active: true, position: 2 },
    )).toBe(true);
  });

  it('считает возвратом переоткрытие закрытой задачи', () => {
    expect(isTaskReturnTransition(
      'task',
      { key: 'done', active: false, position: 4 },
      { key: 'in_progress', active: true, position: 2 },
    )).toBe(true);
  });

  it('не считает возвратом движение вперёд, закрытие и переходы не-задач', () => {
    expect(isTaskReturnTransition(
      'task',
      { key: 'in_progress', active: true, position: 2 },
      { key: 'review', active: true, position: 3 },
    )).toBe(false);
    expect(isTaskReturnTransition(
      'task',
      { key: 'review', active: true, position: 3 },
      { key: 'done', active: false, position: 4 },
    )).toBe(false);
    expect(isTaskReturnTransition(
      'deal',
      { key: 'done', active: false, position: 4 },
      { key: 'in_progress', active: true, position: 2 },
    )).toBe(false);
  });
});

describe('validateReturnReason (#404)', () => {
  it('принимает все 5 канонических причин и обрезает пояснение', () => {
    const resolved = validateReturnReason('not_working', '  падает 500 на сохранении  ');
    expect(resolved).toEqual({
      reason: 'not_working',
      note: 'падает 500 на сохранении',
      label: 'Не работает',
      formatted: 'Не работает: падает 500 на сохранении',
    });
  });

  it('требует пояснение для причины other и отклоняет неизвестные значения', () => {
    expect(() => validateReturnReason('other', '   ')).toThrowError(/пояснение/i);
    expect(() => validateReturnReason('unknown_code')).toThrowError(/причину возврата/i);
    expect(() => validateReturnReason('no_tests', 'x'.repeat(1001))).toThrowError(/длиннее/i);
    expect(validateReturnReason('other', 'Нужен другой формат выгрузки').note).toBe('Нужен другой формат выгрузки');
  });
});

describe('enforceReturnReason (#404)', () => {
  const fromReview = { key: 'review', active: true, position: 3 };
  const toWork = { key: 'in_progress', active: true, position: 2 };

  it('требует причину с кодом return_reason_required при возврате чужой задачи', async () => {
    const db = fakeDb([10, 11]);
    await expect(enforceReturnReason(db, {
      recordId: 500,
      typeKey: 'task',
      from: fromReview,
      to: toWork,
      actorId: 99,
    })).rejects.toMatchObject({
      status: 400,
      code: RETURN_REASON_REQUIRED_CODE,
      allowed: [...TASK_RETURN_REASON_KEYS],
    });
  });

  it('разрешает возврат чужой задачи с валидной причиной', async () => {
    const db = fakeDb([10]);
    const res = await enforceReturnReason(db, {
      recordId: 500,
      typeKey: 'task',
      from: fromReview,
      to: toWork,
      actorId: 99,
      returnReason: 'off_mockup',
      returnNote: 'Кнопка съехала на мобильном',
    });
    expect(res.isReturn).toBe(true);
    expect(res.resolved?.reason).toBe('off_mockup');
    expect(res.resolved?.note).toBe('Кнопка съехала на мобильном');
  });

  it('не требует причину, если исполнитель возвращает свою задачу, задача без исполнителя или путь системный', async () => {
    const own = await enforceReturnReason(fakeDb([99]), {
      recordId: 500,
      typeKey: 'task',
      from: fromReview,
      to: toWork,
      actorId: 99,
    });
    expect(own).toEqual({ isReturn: true, resolved: null });

    const unassigned = await enforceReturnReason(fakeDb([]), {
      recordId: 500,
      typeKey: 'task',
      from: fromReview,
      to: toWork,
      actorId: 99,
    });
    expect(unassigned).toEqual({ isReturn: true, resolved: null });

    const system = await enforceReturnReason(fakeDb([10]), {
      recordId: 500,
      typeKey: 'task',
      from: fromReview,
      to: toWork,
      actorId: 99,
      system: true,
    });
    expect(system).toEqual({ isReturn: true, resolved: null });
  });

  it('parseStoredReturnReason отбрасывает мусор и форматирует валидные ключи', () => {
    expect(parseStoredReturnReason('wrong_result', ' Другой отчёт ')).toEqual({
      key: 'wrong_result',
      label: 'Сделано не то',
      note: 'Другой отчёт',
    });
    expect(parseStoredReturnReason('invalid', 'x')).toBeNull();
  });
});
