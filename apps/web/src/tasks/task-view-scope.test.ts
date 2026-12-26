import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetTaskViewScope, setTaskViewScope, taskScopeParams, taskViewScope } from './task-view-scope';
afterEach(resetTaskViewScope);
describe('личный режим задач открывается заново', () => {
  it('расширенный просмотр не переживает новое открытие приложения', async () => {
    setTaskViewScope({ mode: 'all' });
    vi.resetModules();
    const fresh = await import('./task-view-scope');
    expect(fresh.taskScopeParams()).toEqual({ taskScope: 'mine' });
  });
  it('запрос сохраняет выбранного исполнителя при дальнейшем переключении', () => {
    setTaskViewScope({ mode: 'user', userId: 42 });
    const request = taskScopeParams();
    resetTaskViewScope();
    expect(request).toEqual({ taskScope: 'user', taskUserId: 42 });
    expect(taskViewScope.value.mode).toBe('mine');
  });
  it('не допускает пустого или некорректного сотрудника', () => {
    for (const userId of [0, -1, NaN, 1.5]) expect(() => setTaskViewScope({ mode: 'user', userId })).toThrow();
    expect(taskScopeParams()).toEqual({ taskScope: 'mine' });
  });
});

describe('срез «Разработки» отдельный (жучки №76, №78)', () => {
  it('в «Разработке» по умолчанию все задачи, в остальных разделах — мои', async () => {
    const { setTaskScopeArea, taskScopeParams: params, resetTaskViewScope: reset } = await import('./task-view-scope');
    reset(true);
    setTaskScopeArea('dev');
    expect(params()).toEqual({ taskScope: 'all' });
    setTaskScopeArea('default');
    expect(params()).toEqual({ taskScope: 'mine' });
  });
  it('выбор в одной области не меняет другую', async () => {
    const mod = await import('./task-view-scope');
    mod.resetTaskViewScope(true);
    mod.setTaskScopeArea('dev');
    mod.setTaskViewScope({ mode: 'mine' });
    mod.setTaskScopeArea('default');
    mod.setTaskViewScope({ mode: 'all' });
    mod.setTaskScopeArea('dev');
    expect(mod.taskScopeParams()).toEqual({ taskScope: 'mine' });
    mod.setTaskScopeArea('default');
    expect(mod.taskScopeParams()).toEqual({ taskScope: 'all' });
    mod.resetTaskViewScope(true);
  });
});
