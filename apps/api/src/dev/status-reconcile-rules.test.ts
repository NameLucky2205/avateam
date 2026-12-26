import { describe, expect, it } from 'vitest';
import { planColumnReconciliation, type ReconcileRecord } from './status-reconcile-rules.js';
const record = (patch: Partial<ReconcileRecord> = {}): ReconcileRecord => ({
  id: 10, title: 'Работа', columnId: 1, typeKey: 'task', statusKey: 'done', statusName: 'Выполнена', active: false, ...patch,
});
describe('согласование колонок со статусом', () => {
  it('готовит колонку завершения, если её ещё нет', () => {
    const plan = planColumnReconciliation([{ id: 1, name: 'Бэклог', statusKey: 'new', stage: 'backlog', position: 0 }], [record()]);
    expect(plan.newColumns).toEqual([{ name: 'Выполнена', statusKey: 'done', stage: 'done' }]);
    expect(plan.moves[0]?.targetColumnId).toBeNull();
  });
  it('сохраняет ручной выбор между колонками с одинаковой проекцией', () => {
    expect(planColumnReconciliation([{ id: 1, name: 'Уточнение', statusKey: 'new', stage: 'active', position: 0 }],
      [record({ statusKey: 'new', active: true })]).moves).toEqual([]);
  });
  it('переносит открытые карточки и не переоткрывает завершённые', () => {
    const columns = [{ id: 1, name: 'Бэклог', statusKey: 'new', stage: 'backlog', position: 0 },
      { id: 2, name: 'Работа', statusKey: 'in_progress', stage: 'active', position: 1 },
      { id: 3, name: 'Готово', statusKey: 'done', stage: 'done', position: 2 }];
    expect(planColumnReconciliation(columns, [record({ statusKey: 'in_progress', active: true })]).moves[0]?.targetColumnId).toBe(2);
    expect(planColumnReconciliation(columns, [record({ statusKey: 'cancelled', columnId: 3 })]).moves).toEqual([]);
  });
});
