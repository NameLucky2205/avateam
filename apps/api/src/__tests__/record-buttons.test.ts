import { describe, expect, it } from 'vitest';
import { visibleButtons, type ButtonRow } from '../record-buttons.js';

/**
 * Блок «Действия» (жучок №201, п. 3 жучка №116): у задачи «В работе» оставалась
 * кнопка «В работу», у выполненной — «Завершить». Кнопка, которая переводит
 * запись в её же статус, ничего не делает, а переход, которого нет в графе
 * процесса, сервер всё равно отклонит, — такие кнопки не показываем.
 */
const btn = (over: Partial<ButtonRow>): ButtonRow => ({
  id: 1, label: 'Кнопка', targetStatusKey: null, scenarioId: null, showConditions: null, ...over,
});

const ctx = { status: 'in_progress', title: 'Задача', data: {} };

describe('visibleButtons', () => {
  it('кнопка перехода в текущий статус скрыта, остальные на месте', () => {
    const got = visibleButtons([
      btn({ id: 1, label: 'Завершить', targetStatusKey: 'done' }),
      btn({ id: 2, label: 'В работу', targetStatusKey: 'in_progress' }),
    ], ctx, null);
    expect(got.map((b) => b.label)).toEqual(['Завершить']);
  });

  it('кнопку со сценарием в текущий статус оставляем — сценарий делает ещё что-то', () => {
    const got = visibleButtons([btn({ targetStatusKey: 'in_progress', scenarioId: 5 })], ctx, null);
    expect(got).toHaveLength(1);
  });

  it('при заданном графе переходов недостижимый статус скрыт', () => {
    const got = visibleButtons([
      btn({ id: 1, label: 'Завершить', targetStatusKey: 'done' }),
      btn({ id: 2, label: 'Вернуть в новые', targetStatusKey: 'new' }),
    ], ctx, new Set(['done']));
    expect(got.map((b) => b.label)).toEqual(['Завершить']);
  });

  it('без графа (null) любой переход допустим', () => {
    const got = visibleButtons([btn({ targetStatusKey: 'new' })], ctx, null);
    expect(got).toHaveLength(1);
  });

  it('условия показа по-прежнему работают', () => {
    const onlyNew = { logic: 'AND', items: [{ field: 'status', op: 'eq', value: 'new' }] };
    const got = visibleButtons([btn({ label: 'Взять', showConditions: onlyNew })], ctx, null);
    expect(got).toHaveLength(0);
  });

  it('кнопка без перехода (только сценарий) не зависит от статуса', () => {
    const got = visibleButtons([btn({ scenarioId: 3 })], ctx, new Set());
    expect(got).toHaveLength(1);
  });
});
