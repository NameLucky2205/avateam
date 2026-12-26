// Числа на вкладках: приходят после экрана и только от своего проекта (GitLab #402).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';

const navCounts = vi.hoisted(() => vi.fn());
vi.mock('../api', () => ({ api: { devBacklog: { navCounts } } }));
import { useNavCounts } from './nav-counts';

const answer = (intake: number) => ({ intake, backlog: 0, releases: 0, sprint: null });
let scope = effectScope();
beforeEach(() => { vi.useFakeTimers(); navCounts.mockReset(); scope = effectScope(); });
afterEach(() => { scope.stop(); vi.useRealTimers(); });

describe('useNavCounts', () => {
  it('спрашивает не сразу, частые поводы сливает в один запрос', async () => {
    navCounts.mockResolvedValue(answer(12));
    const [project, screen] = [ref<number | null>(7), ref('board')];
    const counts = scope.run(() => useNavCounts(project, [screen]))!;
    expect(navCounts).not.toHaveBeenCalled();
    screen.value = 'intake'; await nextTick();
    screen.value = 'backlog'; await nextTick();
    await vi.runAllTimersAsync();
    expect(navCounts).toHaveBeenCalledTimes(1);
    expect(counts.value).toEqual(answer(12));
  });

  it('чужих чисел не показывает: со сменой проекта они гаснут, запоздалый ответ отброшен', async () => {
    let late: (v: unknown) => void = () => {};
    navCounts.mockImplementationOnce(() => new Promise((r) => { late = r; })).mockResolvedValueOnce(answer(2));
    const project = ref<number | null>(7);
    const counts = scope.run(() => useNavCounts(project, []))!;
    await vi.runAllTimersAsync();
    project.value = 8; await nextTick();
    await vi.runAllTimersAsync();
    late(answer(99)); await vi.runAllTimersAsync();
    expect(counts.value).toEqual(answer(2));
    project.value = null;
    expect(counts.value).toBeNull();
  });

  it('отказ сервера оставляет прежние числа', async () => {
    navCounts.mockResolvedValueOnce(answer(3)).mockRejectedValueOnce(new Error('нет связи'));
    const screen = ref('a');
    const counts = scope.run(() => useNavCounts(ref(7), [screen]))!;
    await vi.runAllTimersAsync();
    screen.value = 'b'; await nextTick();
    await vi.runAllTimersAsync();
    expect(counts.value).toEqual(answer(3));
  });
});
